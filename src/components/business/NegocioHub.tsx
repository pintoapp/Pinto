'use client';

import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { BadgeCheck, BookOpen, CalendarCheck, ExternalLink, PlusSquare, Settings, Tag } from 'lucide-react';
import { tap } from '@/lib/haptics';

/**
 * Accesos directos del panel del negocio.
 *
 * El panel crecía en tarjetas sueltas y lo que el dueño usa todos los días
 * (publicar, promos) quedaba abajo de todo. Esta grilla pone las siete
 * herramientas a un toque, con un texto corto que dice para qué sirve cada
 * una — el dueño de un café no tiene por qué saber qué es "Campañas".
 *
 * En Pintó el negocio no vende: la app le lleva gente al local. Por eso no
 * hay pedidos ni cobros acá; la carta es vidriera.
 *
 * Los contadores son opcionales: el panel los pasa si ya los tiene (por
 * ejemplo, reservas por confirmar) para no repetir consultas acá adentro.
 */

interface Tile {
  href: string;
  label: string;
  hint: string;
  Icon: LucideIcon;
  tint: string;
  badgeKey?: keyof NegocioHubBadges;
}

export interface NegocioHubBadges {
  /** Reservas confirmadas que todavía no vinieron. */
  reservas?: number;
}

const TILES: Tile[] = [
  { href: '/negocio/publicar/', label: 'Publicar', hint: 'Fotos e historias', Icon: PlusSquare, tint: 'bg-accent-50 text-accent-600 dark:bg-accent-500/15' },
  { href: '/negocio/catalogo/', label: 'Catálogo', hint: 'Tu carta y precios', Icon: BookOpen, tint: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15' },
  { href: '/negocio/campanas/', label: 'Promos', hint: 'Descuentos y campañas', Icon: Tag, tint: 'bg-brand-50 text-brand-600 dark:bg-brand-500/15' },
  { href: '/negocio/reservas/', label: 'Reservas', hint: 'Quién viene', Icon: CalendarCheck, tint: 'bg-sky-50 text-sky-600 dark:bg-sky-500/15', badgeKey: 'reservas' },
  { href: '/negocio/plan/', label: 'Mi plan', hint: 'Seguir visible', Icon: BadgeCheck, tint: 'bg-green-50 text-green-600 dark:bg-green-500/15' },
  { href: '/negocio/ajustes/', label: 'Ajustes', hint: 'Logo, QR, respuestas', Icon: Settings, tint: 'bg-subtle text-muted' },
];

export function NegocioHub({ businessId, badges = {} }: { businessId?: string | null; badges?: NegocioHubBadges }) {
  const tiles: Tile[] = businessId
    ? [...TILES, { href: `/local/?id=${businessId}`, label: 'Ver mi página', hint: 'Como la ven tus clientes', Icon: ExternalLink, tint: 'bg-subtle text-ink-soft' }]
    : TILES;

  return (
    <nav aria-label="Herramientas del negocio" className="grid grid-cols-2 gap-2">
      {tiles.map(({ href, label, hint, Icon, tint, badgeKey }) => {
        const n = badgeKey ? badges[badgeKey] ?? 0 : 0;
        return (
          <Link
            key={href}
            href={href}
            onClick={() => { void tap(); }}
            className="relative flex items-center gap-3 min-h-[64px] p-3 rounded-2xl border border-line bg-surface shadow-sm active:scale-[0.98] transition"
          >
            <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${tint}`}>
              <Icon size={20} />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-ink truncate">{label}</span>
              <span className="block text-[0.7rem] text-muted truncate">{hint}</span>
            </span>
            {n > 0 && (
              <span className="absolute top-2 right-2 min-w-[20px] h-5 px-1.5 rounded-full bg-brand-500 text-white text-[0.7rem] font-bold flex items-center justify-center">
                {n > 99 ? '99+' : n}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

export default NegocioHub;
