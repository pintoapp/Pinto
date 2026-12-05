'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * Hoja inferior ("bottom sheet").
 *
 * En el celular un modal centrado queda lejos del pulgar y tapa el contexto.
 * La hoja sale de abajo, se cierra tirándola hacia abajo, con Escape o
 * tocando afuera, y su pie (el botón de pagar, por ejemplo) queda siempre a
 * mano encima del home indicator.
 *
 * Va por encima de la barra inferior (z-60 > z-50 del BottomNav): mientras
 * está abierta no tiene sentido navegar a otra pestaña por debajo.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  footer,
  labelledBy,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  /** Barra fija al pie (CTA). */
  footer?: ReactNode;
  labelledBy?: string;
}) {
  const [arrastre, setArrastre] = useState(0);
  const inicioY = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    document.addEventListener('keydown', onKey);
    // Sin esto, el scroll dentro de la hoja "se escapa" al body de atrás
    // cuando llega al final, y en iOS la página se mueve debajo.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // El foco entra a la hoja para lectores de pantalla y teclado.
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  useEffect(() => { if (!open) setArrastre(0); }, [open]);

  if (!open) return null;

  // El gesto se toma solo desde la manija/encabezado: si se tomara desde el
  // contenido, scrollear la lista hacia arriba cerraría la hoja.
  const onTouchStart = (e: React.TouchEvent) => { inicioY.current = e.touches[0].clientY; };
  const onTouchMove = (e: React.TouchEvent) => {
    if (inicioY.current == null) return;
    setArrastre(Math.max(0, e.touches[0].clientY - inicioY.current));
  };
  const onTouchEnd = () => {
    if (arrastre > 90) onClose();
    else setArrastre(0);
    inicioY.current = null;
  };

  // Portal al body: dentro de un ancestro con transform (PullToRefresh) el
  // z-index no le gana a la barra inferior.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center" role="presentation">
      <div className="absolute inset-0 bg-black/50 animate-fade-in" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className="relative w-full max-w-lg bg-surface rounded-t-3xl shadow-2xl flex flex-col max-h-[88dvh] animate-slide-up outline-none"
        style={{
          transform: arrastre ? `translateY(${arrastre}px)` : undefined,
          transition: inicioY.current == null ? 'transform .2s ease-out' : 'none',
        }}
      >
        <div
          className="shrink-0 pt-2 pb-1 px-4 touch-none"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div className="mx-auto w-10 h-1.5 rounded-full bg-line-strong" aria-hidden />
          <div className="flex items-center justify-between gap-2 min-h-[44px]">
            <div id={labelledBy} className="font-display font-bold text-lg text-ink truncate">{title}</div>
            <button
              onClick={onClose}
              aria-label="Cerrar"
              className="-mr-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-muted rounded-full active:bg-subtle"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>

        {footer ? (
          <div
            className="shrink-0 border-t border-line px-4 pt-3 bg-surface"
            style={{ paddingBottom: 'calc(0.75rem + var(--sab, 0px))' }}
          >
            {footer}
          </div>
        ) : (
          <div className="shrink-0" style={{ height: 'var(--sab, 0px)' }} />
        )}
      </div>
    </div>
  , document.body);
}
