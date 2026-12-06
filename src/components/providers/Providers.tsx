'use client';

import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/lib/auth';
import { useState, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { esPortada } from '@/lib/portada';
import { startNotificationPolling, stopNotificationPolling, onNotificationsChanged } from '@/lib/notifications';
import { onNavigationRequest, navigateTo, requestNavigation } from '@/lib/navigation';
import { startPwa, setBadge } from '@/lib/pwa';
import { safeRoute } from '@/lib/pushNotifications';
import { useUnreadCount, UNREAD_KEY, AVISOS_KEY } from '@/lib/inbox';
import { PwaPrompts } from '@/components/pwa/PwaPrompts';
import { FirstRun } from '@/components/pwa/FirstRun';
import { useRouter, usePathname } from 'next/navigation';
import { ErrorBoundary } from '@/components/shared/ErrorBoundary';
import { TemaProvider } from '@/lib/theme';
import { initErrorReporting } from '@/lib/errorReport';
import { enNavegadorMovil, esRutaSinPortada } from '@/lib/vistaNavegador';
import { hrefDeApp } from '@/components/shared/basePath';

function NotificationManager() {
  // Se depende de user.id y no del objeto `user`: supabase-js devuelve una
  // instancia nueva en cada refresco de token, así que con [user] el efecto
  // se reejecutaba cada hora y reiniciaba el polling sin necesidad.
  const userId = useAuth().user?.id ?? null;
  const queryClient = useQueryClient();
  const prevUser = useRef<string | null>(null);
  const sinLeer = useUnreadCount();

  useEffect(() => {
    // Cambió la cuenta en este teléfono (logout, o login de otra persona):
    // nada de lo cacheado del anterior puede quedar a la vista.
    if (prevUser.current && prevUser.current !== userId) queryClient.clear();
    prevUser.current = userId;

    if (!userId) {
      stopNotificationPolling();
      return;
    }
    startNotificationPolling(userId);
    const off = onNotificationsChanged(() => {
      void queryClient.invalidateQueries({ queryKey: UNREAD_KEY });
      void queryClient.invalidateQueries({ queryKey: AVISOS_KEY });
    });
    return () => {
      off();
      stopNotificationPolling();
    };
  }, [userId, queryClient]);

  // El globito sobre el ícono de la app instalada, como WhatsApp.
  useEffect(() => { void setBadge(userId ? sinLeer : 0); }, [sinLeer, userId]);

  // Mensajes del service worker: un toque en una notificación navega sin
  // recargar; un push que llega con la app abierta refresca los datos.
  useEffect(() => startPwa(
    (route) => { const r = safeRoute(route); if (r) requestNavigation(r); },
    () => {
      void queryClient.invalidateQueries({ queryKey: UNREAD_KEY });
      void queryClient.invalidateQueries({ queryKey: AVISOS_KEY });
    },
  ), [queryClient]);

  return null;
}

/**
 * Ejecuta las navegaciones que piden los listeners de notificación.
 *
 * Antes esos listeners hacían window.location.assign(), o sea una petición
 * real al servidor local de Capacitor. Cuando ese servidor no resolvía la
 * ruta caía al index.html de la raíz y el usuario terminaba en la home, sin
 * el parámetro. Con router.push() la navegación es del lado del cliente:
 * no hay petición, no hay 404 y el query string llega intacto.
 */
function NotificationRouter() {
  const router = useRouter();
  const queryClient = useQueryClient();

  useEffect(() => onNavigationRequest((route) => {
    // Una notificación significa que algo cambió en el servidor. Con
    // staleTime de 60 s, react-query servía lo que tenía cacheado y la
    // pantalla de destino mostraba datos viejos: llegaba el aviso de "X
    // quiere sumarse", se abría el plan y la solicitud no estaba hasta
    // reiniciar la app.
    //
    // invalidateQueries() sin filtro solo refetchea las consultas activas,
    // así que el costo real es el de la pantalla a la que se entra.
    void queryClient.invalidateQueries();

    try {
      router.push(route);
    } catch {
      // Si el router no está disponible por lo que sea, al menos intentar
      // la navegación dura con la barra final normalizada.
      navigateTo(route);
    }
  }), [router, queryClient]);

  return null;
}

/**
 * El boundary se reinicia al cambiar de ruta.
 *
 * Sin la `key`, una pantalla que explotó dejaba el mensaje de error fijo:
 * el estado del boundary sobrevive a la navegación y el usuario veía "algo
 * se rompió" incluso en pantallas sanas.
 */
function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return <ErrorBoundary key={pathname}>{children}</ErrorBoundary>;
}

const sinCambios = () => () => {};

// Una sola vez por carga de la página (es idempotente; el efecto puede
// correr dos veces en desarrollo).
function ErrorReporter() {
  useEffect(() => { initErrorReporting(); }, []);
  return null;
}

/**
 * En el navegador del celular se ven algunas páginas sueltas (portada.ts),
 * pero desde ellas un link o el botón "atrás" navegan del lado del cliente
 * y el script de portada no vuelve a correr: se vería la app entera. Si la
 * ruta nueva no es una de las sueltas, se recarga de verdad y aparece la
 * portada de instalación, como si se hubiera abierto ese link.
 */
function GuardiaNavegador() {
  const pathname = usePathname();
  useEffect(() => {
    if (!pathname || esPortada() || !enNavegadorMovil() || esRutaSinPortada(pathname)) return;
    const destino = hrefDeApp(`${pathname}${window.location.search}`);
    // Seguro contra un bucle: si el script de portada no se pudo correr, la
    // recarga caería acá otra vez. Una sola recarga por destino cada 10 s.
    try {
      const k = 'pinto:guardia-navegador';
      const [ult, t] = (window.sessionStorage.getItem(k) || '').split('|');
      if (ult === destino && Date.now() - Number(t) < 10_000) return;
      window.sessionStorage.setItem(k, `${destino}|${Date.now()}`);
    } catch { /* sin storage: se recarga igual */ }
    window.location.replace(destino);
  }, [pathname]);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  // En la portada de instalación la app no se monta: ni pantallas ni
  // consultas. NotificationManager sí, porque registra el service worker y
  // escucha el beforeinstallprompt que habilita el botón "Instalar".
  const portada = useSyncExternalStore(sinCambios, esPortada, () => false);
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60,       // 1 min
        gcTime: 1000 * 60 * 5,      // 5 min
        retry: 1,
        // En una PWA "volver a la app" es el foco de la ventana: refrescar
        // ahí es lo que hace que no se vean datos de hace una hora.
        refetchOnWindowFocus: true,
        networkMode: 'always',
      },
    },
  }));

  return (
    <QueryClientProvider client={queryClient}>
      <TemaProvider>
      <AuthProvider>
        <ErrorReporter />
        <GuardiaNavegador />
        <NotificationManager />
        <NotificationRouter />
        {!portada && <RouteErrorBoundary>{children}</RouteErrorBoundary>}
        <PwaPrompts />
        <FirstRun />
      </AuthProvider>
      </TemaProvider>
    </QueryClientProvider>
  );
}
