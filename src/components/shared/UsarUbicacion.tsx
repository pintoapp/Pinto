'use client';

import { Navigation } from 'lucide-react';
import { tap } from '@/lib/haptics';

/**
 * Botón "Usar mi ubicación".
 *
 * useUserLocation() ya no pide permiso al montar (un cartel sin contexto se
 * rechaza y después no se puede volver a pedir): sólo se resuelve sola si el
 * permiso ya estaba concedido. Si no, la pantalla muestra este botón y la
 * ubicación se pide desde el toque.
 */
export function UsarUbicacionBoton({
  onClick,
  loading,
  className = '',
}: {
  onClick: () => void;
  loading?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => { void tap(); onClick(); }}
      disabled={loading}
      className={`inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 bg-brand-500 text-white rounded-xl font-medium text-sm disabled:opacity-60 active:scale-95 transition ${className}`}
    >
      <Navigation size={16} className={loading ? 'animate-pulse' : ''} />
      {loading ? 'Buscando tu ubicación...' : 'Usar mi ubicación'}
    </button>
  );
}
