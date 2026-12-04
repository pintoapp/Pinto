'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Download, RefreshCw, X } from 'lucide-react';
import { onPwaChange, updateAvailable, applyUpdate, installMode, isStandalone } from '@/lib/pwa';
import { tap } from '@/lib/haptics';

const DISMISS_KEY = 'pinto:install-dismissed-until';
const VISITS_KEY = 'pinto:visits';
const SESSION_KEY = 'pinto:visit-counted';
/** La misma clave que usa components/shared/Onboarding.tsx. */
const ONBOARDING_KEY = 'pinto-onboarding-visto';

function usePwa<T>(get: () => T, server: T): T {
  return useSyncExternalStore(onPwaChange, get, () => server);
}

/**
 * Lo que la PWA tiene que decirle al usuario sin que lo pida:
 *  - "Hay una versión nueva" (el worker nuevo está esperando).
 *  - "Instalá Pintó" en el teléfono, a partir de la segunda visita, y no de
 *    nuevo por 7 días si lo cierra. Un cartel en la primera visita, antes de
 *    ver nada, se cierra sin leer.
 *  - La clase keyboard-open en el body, para esconder la barra inferior
 *    cuando el teclado ocupa media pantalla.
 */
export function PwaPrompts() {
  const pathname = usePathname();
  const hayVersion = usePwa(updateAvailable, false);
  const modo = usePwa(installMode, 'desktop');
  const [mostrarInstalar, setMostrarInstalar] = useState(false);

  useEffect(() => {
    if (isStandalone()) return;
    try {
      // Una visita = una sesión, no cada recarga o navegación dura.
      let visitas = Number(localStorage.getItem(VISITS_KEY) || 0);
      if (!sessionStorage.getItem(SESSION_KEY)) {
        sessionStorage.setItem(SESSION_KEY, '1');
        visitas += 1;
        localStorage.setItem(VISITS_KEY, String(visitas));
      }
      const hasta = Number(localStorage.getItem(DISMISS_KEY) || 0);
      // Nunca encima del onboarding: primero que entienda qué es Pintó.
      const vioOnboarding = !!localStorage.getItem(ONBOARDING_KEY);
      if (visitas >= 2 && vioOnboarding && hasta < Date.now()) setMostrarInstalar(true);
    } catch { /* storage bloqueado: no insistir */ }
  }, []);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const abierto = window.innerHeight - vv.height > 150;
      document.body.classList.toggle('keyboard-open', abierto);
    };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, []);

  const cerrar = () => {
    setMostrarInstalar(false);
    try { localStorage.setItem(DISMISS_KEY, String(Date.now() + 7 * 86_400_000)); } catch { /* nada */ }
  };

  const enInstalar = pathname?.startsWith('/instalar');
  const ofrecer = mostrarInstalar && !enInstalar && modo !== 'installed' && modo !== 'desktop';

  if (hayVersion) {
    return (
      <div role="status" className="fixed inset-x-3 z-[60] mx-auto max-w-md animate-slide-up"
        style={{ bottom: 'calc(4.75rem + env(safe-area-inset-bottom))' }}>
        <div className="flex items-center gap-3 rounded-2xl bg-ink text-canvas px-4 py-3 shadow-2xl">
          <RefreshCw size={18} aria-hidden />
          <p className="flex-1 text-sm font-medium">Hay una versión nueva de Pintó</p>
          <button onClick={() => { void tap(); applyUpdate(); }}
            className="min-h-[44px] px-4 rounded-xl bg-brand-500 text-white text-sm font-bold">
            Actualizar
          </button>
        </div>
      </div>
    );
  }

  if (!ofrecer) return null;

  return (
    <div className="fixed inset-x-3 z-[60] mx-auto max-w-md animate-slide-up"
      style={{ bottom: 'calc(4.75rem + env(safe-area-inset-bottom))' }}>
      <div className="flex items-center gap-3 rounded-2xl glass shadow-2xl px-4 py-3">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white flex items-center justify-center shrink-0">
          <Download size={20} aria-hidden />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-bold text-ink">Instalá Pintó</p>
          <p className="text-xs text-muted">Abre al toque y te avisa de tus planes. Sin tienda, ocupa casi nada.</p>
        </div>
        <Link href="/instalar/" onClick={() => void tap()}
          className="min-h-[44px] px-4 flex items-center rounded-xl bg-brand-500 text-white text-sm font-bold">
          Instalar
        </Link>
        <button onClick={cerrar} aria-label="Ahora no" className="w-11 h-11 -mr-2 flex items-center justify-center text-faint">
          <X size={18} />
        </button>
      </div>
    </div>
  );
}
