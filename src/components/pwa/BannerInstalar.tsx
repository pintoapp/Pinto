'use client';

import { Download } from 'lucide-react';
import { BASE } from '@/lib/pwa';
import { pedirInstalar } from '@/lib/vistaNavegador';
import { tap } from '@/lib/haptics';

/**
 * Barra de abajo en una página compartida abierta en el navegador del
 * celular (lib/vistaNavegador.ts). Ocupa el lugar del BottomNav —misma
 * altura—, así que las barras que las páginas apoyan encima (la del pedido,
 * los avisos) quedan donde estaban.
 */
export function BannerInstalar() {
  return (
    <div className="bottom-nav fixed bottom-0 inset-x-0 z-50 glass border-t border-line-strong/60 safe-bottom">
      <div className="flex items-center gap-3 h-16 max-w-lg mx-auto px-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${BASE}/icons/icon-192.png`} alt="" width={36} height={36} className="rounded-lg shrink-0" />
        <p className="flex-1 min-w-0 text-[0.8rem] leading-tight text-ink-soft">
          <b className="text-ink">Pintó</b> · Instalá la app para reservar, seguir y unirte a planes
        </p>
        <button
          onClick={() => { void tap(); pedirInstalar(); }}
          className="shrink-0 min-h-[44px] px-4 rounded-xl bg-gradient-to-r from-brand-500 to-accent-500 text-white text-sm font-bold shadow-md flex items-center gap-1.5 active:scale-95 transition"
        >
          <Download size={16} aria-hidden /> Instalar
        </button>
      </div>
    </div>
  );
}
