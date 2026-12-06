'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Home, Users, Bell, User, LayoutDashboard, MessageCircle, ClipboardList, PlusSquare } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useUnreadCount } from '@/lib/inbox';
import { tap } from '@/lib/haptics';
import { useMyBusiness } from '@/lib/business';
import { usePendingRequestsCount } from '@/lib/negocioPedidos';
import { useEnNavegadorMovil, esRutaCompartible } from '@/lib/vistaNavegador';
import { BannerInstalar } from '@/components/pwa/BannerInstalar';

/**
 * Barra inferior.
 *
 * Antes eran SEIS pestañas para usuarios: Inicio, Feed, Explorar, Planes,
 * Cerca, Perfil. Dos problemas.
 *
 * El de forma: en un teléfono de 360 px son 60 px por pestaña con etiqueta
 * de 10 px. Instagram, WhatsApp y TikTok usan cuatro o cinco, y no por
 * moda: abajo de ~64 px el pulgar empieza a errar.
 *
 * El de fondo, peor: CINCO de las seis eran "contenido". Nadie nuevo podía
 * saber la diferencia entre Inicio, Feed y Explorar, así que la barra no
 * enseñaba el modelo mental de la app, lo escondía.
 *
 * Ahora son cinco y cada una es una intención distinta: descubrir (Inicio),
 * organizar (Planes), hablar (Mensajes, el reemplazo de WhatsApp con los
 * negocios), enterarse (Avisos), vos (Perfil). Explorar, Cerca y Comunidad
 * son accesos desde Inicio, que es de donde salen.
 *
 * El negocio tiene en el centro "Publicar": es lo que más hace en el día,
 * como el + de Instagram. Al lado, "Pedidos" (028) con el globito de lo que
 * espera respuesta: un pedido o una reserva que el negocio no ve a tiempo es
 * un cliente que Pintó le trajo y se pierde. Promos sigue a un toque desde
 * el panel.
 */

const userNav = [
  { href: '/', label: 'Inicio', icon: Home },
  { href: '/planes', label: 'Planes', icon: Users },
  { href: '/mensajes', label: 'Mensajes', icon: MessageCircle },
  { href: '/avisos', label: 'Avisos', icon: Bell, conGlobo: true },
  { href: '/perfil', label: 'Perfil', icon: User },
];

const businessNav = [
  { href: '/negocio', label: 'Panel', icon: LayoutDashboard },
  { href: '/negocio/pedidos', label: 'Pedidos', icon: ClipboardList, conPendientes: true },
  { href: '/negocio/publicar', label: 'Publicar', icon: PlusSquare },
  { href: '/negocio/mensajes', label: 'Mensajes', icon: MessageCircle },
  { href: '/avisos', label: 'Avisos', icon: Bell, conGlobo: true },
];

export function BottomNav() {
  const pathname = usePathname();
  const { role } = useAuth();
  const sinLeer = useUnreadCount();
  const esNegocio = role === 'business';
  const { business } = useMyBusiness({ enabled: esNegocio });
  // La barra está montada siempre: es el lugar para escuchar en vivo.
  const pendientes = usePendingRequestsCount(esNegocio ? business?.id : undefined, { live: true });
  const enNavegador = useEnNavegadorMovil();

  // En el navegador del celular solo se ven las páginas sueltas (legales,
  // links de mail, y lo compartido): la navegación llevaría a la portada. En
  // lo compartido, su lugar lo ocupa la barra de "Instalá la app".
  if (enNavegador) return esRutaCompartible(pathname) ? <BannerInstalar /> : null;

  if (pathname?.startsWith('/login') || pathname?.startsWith('/registro') || pathname?.startsWith('/instalar') || pathname?.startsWith('/confirmado')) return null;
  if (role === 'admin' && pathname?.startsWith('/admin')) return null;

  const navItems = role === 'business' ? businessNav : userNav;

  return (
    <nav className="bottom-nav fixed bottom-0 inset-x-0 z-50 glass border-t border-line-strong/60 safe-bottom">
      {/* h-16 y no h-14: con el ícono y la etiqueta, 56 px dejaban un área de
          toque por debajo del mínimo de 48 dp que pide Material. */}
      <div className="flex items-stretch justify-around h-16 max-w-lg mx-auto px-1">
        {navItems.map(({ href, label, icon: Icon, ...resto }) => {
          const isActive = href === '/'
            ? pathname === '/'
            : href === '/negocio'
              ? pathname === '/negocio'
              : pathname?.startsWith(href);
          const globo = 'conGlobo' in resto && resto.conGlobo
            ? sinLeer
            : 'conPendientes' in resto && resto.conPendientes ? pendientes : 0;

          return (
            <Link
              key={href}
              href={href}
              onClick={() => void tap()}
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex-1 flex flex-col items-center justify-center gap-0.5 text-[0.65rem] font-medium transition-colors
                ${isActive ? 'text-brand-500' : 'text-faint active:text-muted'}`}
            >
              <span className="relative">
                <Icon size={22} strokeWidth={isActive ? 2.5 : 1.8} />

                {/*
                  El globito. El contador de no leídos existía pero vivía
                  adentro de una pantalla, así que sólo lo veías si ya habías
                  entrado. En una app social el globito ES el motivo de
                  volver: sin él todo depende del push, que es justo lo que
                  el usuario puede apagar.
                */}
                {globo > 0 && (
                  <span
                    aria-label={'conPendientes' in resto ? `${globo} por responder` : `${globo} sin leer`}
                    className="absolute -top-1.5 -right-2 min-w-[18px] h-[18px] px-1 rounded-full bg-brand-500 text-white text-[0.6rem] font-bold flex items-center justify-center ring-2 ring-canvas"
                  >
                    {globo > 99 ? '99+' : globo}
                  </span>
                )}
              </span>
              <span>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
