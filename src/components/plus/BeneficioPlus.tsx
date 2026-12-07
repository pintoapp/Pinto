'use client';

import Link from 'next/link';
import { Star } from 'lucide-react';

/**
 * El beneficio Plus de un local, en dorado: "⭐ Plus: 10% extra", "⭐ Plus: clase de prueba gratis".
 *
 * Para quien no es Plus, tocarlo lleva a /plus (es la mejor vidriera del
 * club: un beneficio concreto en el local que está mirando).
 */
export function BeneficioPlus({
  perk,
  esPlus,
  compacto = false,
  className = '',
}: {
  perk: string;
  esPlus: boolean;
  compacto?: boolean;
  className?: string;
}) {
  const cls = `inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300 font-semibold ${
    compacto ? 'text-[0.7rem] px-2.5 py-1' : 'text-xs px-3 py-1.5 min-h-[32px]'
  } ${className}`;
  const contenido = (
    <>
      <Star size={compacto ? 11 : 13} className="fill-amber-400 text-amber-500 shrink-0" aria-hidden />
      <span className="truncate">Plus: {perk}</span>
    </>
  );
  if (esPlus) return <span className={cls}>{contenido}</span>;
  return (
    <Link href="/plus" className={cls} aria-label={`Beneficio Plus: ${perk}. Ver Pintó Plus`}>
      {contenido}
    </Link>
  );
}
