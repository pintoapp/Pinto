'use client';

import { useEffect, useState } from 'react';
import { BadgeCheck } from 'lucide-react';

/**
 * Tilde de verificado.
 *
 * Desde 024 "verificado" significa "paga un plan": no es una insignia de
 * calidad sino de que el negocio está activo en Pintó. El `title` no se ve
 * en el celular (no hay hover), así que un toque muestra el cartelito.
 */
export function VerifiedBadge({ size = 16, label = 'Negocio verificado' }: { size?: number; label?: string }) {
  const [abierto, setAbierto] = useState(false);

  useEffect(() => {
    if (!abierto) return;
    const t = setTimeout(() => setAbierto(false), 2200);
    return () => clearTimeout(t);
  }, [abierto]);

  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        onClick={e => { e.preventDefault(); e.stopPropagation(); setAbierto(a => !a); }}
        title={label}
        aria-label={label}
        className="inline-flex items-center justify-center text-accent-500"
      >
        <BadgeCheck size={size} className="fill-accent-500 text-white dark:text-surface" aria-hidden />
      </button>
      {abierto && (
        <span
          role="tooltip"
          className="absolute left-1/2 -translate-x-1/2 top-full mt-1 z-30 whitespace-nowrap rounded-lg bg-ink text-canvas text-[0.7rem] font-medium px-2 py-1 shadow-lg animate-fade-in"
        >
          {label}
        </span>
      )}
    </span>
  );
}
