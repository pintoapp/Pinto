'use client';

import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { generateQRSvg } from '@/lib/qr';
import { useMyPlusCard, type PlusCard } from '@/lib/plus';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { BottomSheet } from '@/components/social/BottomSheet';

function fechaLarga(iso: string | null | undefined) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' });
}

/**
 * La tarjeta Plus: lo que el cliente muestra en el local para usar su
 * beneficio. El negocio escanea el QR ("PLUS:XXXXXXXX") o tipea el código
 * de 8 letras (redeem_plus_perk acepta las dos cosas).
 */
export function TarjetaPlus({
  card,
  nombre,
  avatarUrl,
}: {
  card: PlusCard;
  nombre: string;
  avatarUrl: string | null | undefined;
}) {
  const [svg, setSvg] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    generateQRSvg(card.qr, 220)
      .then(s => { if (vivo) setSvg(s); })
      .catch(() => { if (vivo) setSvg(null); });
    return () => { vivo = false; };
  }, [card.qr]);

  const hasta = fechaLarga(card.until);

  return (
    <div className="rounded-3xl p-5 bg-gradient-to-br from-amber-300 via-amber-400 to-amber-500 text-amber-950 shadow-xl shadow-amber-500/25">
      <div className="flex items-center gap-3">
        <span className="w-12 h-12 rounded-full ring-2 ring-white/80 bg-white/40 overflow-hidden flex items-center justify-center font-bold text-lg shrink-0">
          {avatarUrl
            ? <img src={avatarUrl} alt="" className="w-full h-full object-cover" />
            : (nombre?.[0]?.toUpperCase() ?? '😎')}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display font-bold text-lg leading-tight truncate">{nombre}</p>
          <p className="text-xs font-medium text-amber-900/80">{hasta ? `Plus hasta el ${hasta}` : 'Pintó Plus'}</p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-white/35 px-2.5 py-1 text-xs font-black tracking-wide">
          <Star size={12} className="fill-amber-950 text-amber-950" aria-hidden /> PLUS
        </span>
      </div>

      <div className="mt-4 mx-auto w-fit rounded-2xl bg-white p-3 shadow-inner">
        {svg ? (
          <div
            className="w-[200px] h-[200px] [&>svg]:w-full [&>svg]:h-full"
            role="img"
            aria-label="Código QR de tu tarjeta Plus"
            // El SVG lo arma la librería qrcode con el código de la tarjeta:
            // no lleva nada escrito por usuarios.
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : (
          <div className="w-[200px] h-[200px] rounded-xl bg-amber-50" aria-hidden />
        )}
      </div>

      <div className="mt-3 text-center">
        <p className="text-[0.65rem] uppercase tracking-wide text-amber-900/75">o decile este código</p>
        <p className="font-mono text-3xl font-black tracking-[0.25em] mt-0.5 select-all">{card.code}</p>
      </div>
      <p className="mt-3 text-center text-sm font-medium text-amber-900/90">Mostrala en el local para usar tu beneficio</p>
    </div>
  );
}

/** La tarjeta en una hoja inferior, para abrirla desde la página de un local. */
export function TarjetaPlusSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { profile } = useAuth();
  const { data: card, isLoading, error, refetch } = useMyPlusCard(open);

  return (
    <BottomSheet open={open} onClose={onClose} title="Tu tarjeta Plus">
      {isLoading ? (
        <PageSpinner fullScreen={false} onRetry={() => void refetch()} />
      ) : error ? (
        <div className="text-center py-6">
          <p className="text-sm text-muted">No pudimos cargar tu tarjeta.</p>
          <button onClick={() => void refetch()} className="mt-2 min-h-[44px] px-4 text-sm font-medium text-brand-500">Reintentar</button>
        </div>
      ) : card ? (
        <TarjetaPlus card={card} nombre={profile?.full_name || 'Vos'} avatarUrl={profile?.avatar_url} />
      ) : (
        <p className="text-sm text-muted text-center py-6">Tu Plus no está activo ahora. Revisalo en Pintó Plus.</p>
      )}
    </BottomSheet>
  );
}
