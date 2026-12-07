'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { ArrowLeft, X, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { QueryState } from '@/components/shared/QueryState';

/**
 * Piezas comunes de las pantallas del negocio (catálogo, publicar, plan,
 * publicar, plan, ajustes).
 *
 * Están juntas para que las seis se sientan la misma app: mismo encabezado,
 * misma hoja inferior, mismo cartel. Si cada pantalla dibujaba la suya, a la
 * tercera ya había tres alturas de botón distintas y dos formas de confirmar.
 */

/** Distancia desde abajo para todo lo fijo: barra inferior (4rem) + zona segura del teléfono. */
export const ABOVE_NAV = 'calc(4rem + env(safe-area-inset-bottom, 0px))';

// ------------------------------------------------------------
// Encabezado
// ------------------------------------------------------------

export function PageHeader({
  title,
  subtitle,
  back = '/negocio',
  right,
}: {
  title: string;
  subtitle?: string;
  back?: string;
  right?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 bg-canvas/90 backdrop-blur px-2 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-2 flex items-center gap-1">
      <Link
        href={back}
        aria-label="Volver"
        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-muted active:bg-subtle"
      >
        <ArrowLeft size={20} />
      </Link>
      <div className="flex-1 min-w-0">
        <h1 className="text-lg font-display font-bold text-ink truncate">{title}</h1>
        {subtitle && <p className="text-xs text-muted truncate">{subtitle}</p>}
      </div>
      {right}
    </header>
  );
}

// ------------------------------------------------------------
// Hoja inferior
// ------------------------------------------------------------

/**
 * Hoja que sube desde abajo.
 *
 * En el teléfono un modal centrado queda lejos del pulgar y el teclado lo
 * tapa. La hoja vive pegada al borde inferior, deja ver la pantalla de
 * atrás (se entiende de dónde salió) y se cierra tocando afuera, con Escape
 * o con la X. Va por encima de la barra inferior (z-50) para que el botón
 * principal de la hoja no quede debajo de las pestañas.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    // Sin esto, deslizar dentro de la hoja también movía la página de atrás.
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  // Portal al body: dentro de un ancestro con transform (PullToRefresh) el
  // z-index no le gana a la barra inferior.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        aria-label="Cerrar"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 animate-fade-in"
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative w-full max-w-lg max-h-[92dvh] flex flex-col bg-surface rounded-t-3xl shadow-2xl animate-slide-up outline-none"
      >
        <div className="flex items-center gap-2 px-4 pt-3 pb-2 border-b border-line">
          <span className="absolute left-1/2 -translate-x-1/2 top-1.5 w-10 h-1 rounded-full bg-line-strong" aria-hidden />
          <h2 className="flex-1 font-display font-bold text-base text-ink pt-1">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-muted active:bg-subtle"
          >
            <X size={20} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4">{children}</div>
        {footer && (
          <div className="px-4 pt-3 border-t border-line bg-surface pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
            {footer}
          </div>
        )}
        {!footer && <div className="pb-[env(safe-area-inset-bottom,0px)]" />}
      </div>
    </div>
  , document.body);
}

/**
 * Confirmación en hoja inferior.
 *
 * `confirm()` del navegador en una PWA instalada muestra el dominio
 * ("pinto.app dice…") y no deja explicar las consecuencias. Para borrar,
 * desconectar o devolver plata hace falta decir qué pasa después.
 */
export function ConfirmSheet({
  open,
  title,
  children,
  confirmLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <BottomSheet
      open={open}
      onClose={busy ? () => {} : onCancel}
      title={title}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 min-h-[48px] rounded-xl border border-line-strong text-ink-soft font-semibold text-sm disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`flex-1 min-h-[48px] rounded-xl font-bold text-sm text-white disabled:opacity-60 active:scale-[0.98] transition ${
              danger ? 'bg-red-500' : 'bg-brand-500'
            }`}
          >
            {busy ? 'Un momento…' : confirmLabel}
          </button>
        </div>
      }
    >
      <div className="text-sm text-ink-soft space-y-2">{children}</div>
    </BottomSheet>
  );
}

// ------------------------------------------------------------
// Carteles
// ------------------------------------------------------------

const TONES = {
  ok: { box: 'bg-green-50 border-green-200 text-green-800 dark:bg-green-500/15 dark:border-green-500/30 dark:text-green-200', Icon: CheckCircle2 },
  warn: { box: 'bg-yellow-50 border-yellow-200 text-yellow-800 dark:bg-yellow-500/15 dark:border-yellow-500/30 dark:text-yellow-200', Icon: AlertTriangle },
  error: { box: 'bg-red-50 border-red-200 text-red-700 dark:bg-red-500/15 dark:border-red-500/30 dark:text-red-200', Icon: AlertTriangle },
  info: { box: 'bg-accent-50 border-accent-100 text-accent-800 dark:bg-accent-500/15 dark:border-accent-500/30 dark:text-accent-100', Icon: Info },
} as const;

export type BannerTone = keyof typeof TONES;

export function Banner({
  tone = 'info',
  title,
  children,
  onClose,
}: {
  tone?: BannerTone;
  title?: string;
  children?: ReactNode;
  onClose?: () => void;
}) {
  const { box, Icon } = TONES[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex items-start gap-2.5 rounded-2xl border px-3.5 py-3 ${box}`}>
      <Icon size={18} className="shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 text-sm break-words">
        {title && <p className="font-bold">{title}</p>}
        {children && <div className={title ? 'mt-0.5 text-[0.8rem] opacity-90' : ''}>{children}</div>}
      </div>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Cerrar aviso" className="-m-2 min-w-[44px] min-h-[44px] flex items-center justify-center opacity-70">
          <X size={16} />
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------
// Estado "negocio": cargando / error / no hay
// ------------------------------------------------------------

/**
 * Lo que se muestra antes de tener el negocio.
 *
 * Un error al leer el negocio NO quiere decir que no exista: si se ofrecía
 * "Crear mi negocio" ante un corte de red, el dueño terminaba con dos (ver
 * src/lib/business.ts). Por eso error y "no hay" son ramas distintas.
 */
export function BusinessGate({
  isLoading,
  error,
  hasBusiness,
  onRetry,
  isRetrying,
  skeleton,
  children,
}: {
  isLoading: boolean;
  error: unknown;
  hasBusiness: boolean;
  onRetry: () => void;
  isRetrying?: boolean;
  skeleton?: ReactNode;
  children: ReactNode;
}) {
  if (isLoading || error) {
    return (
      <QueryState isLoading={isLoading} error={error} onRetry={onRetry} isRetrying={isRetrying} skeleton={skeleton}>
        {null}
      </QueryState>
    );
  }
  if (!hasBusiness) {
    return (
      <div className="text-center py-16 px-6">
        <p className="text-5xl mb-3">🏪</p>
        <p className="font-display font-bold text-ink">Todavía no creaste tu negocio</p>
        <p className="text-sm text-muted mt-1">Con tu negocio en Pintó mostrás lo que ofrecés y tus promos, y te encuentra gente nueva.</p>
        <Link href="/negocio/nuevo" className="mt-5 inline-flex items-center justify-center min-h-[48px] px-6 rounded-xl bg-brand-500 text-white font-bold">
          Crear mi negocio
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}

// ------------------------------------------------------------
// Edge Functions
// ------------------------------------------------------------

/**
 * Llama a una Edge Function y devuelve el cuerpo, o lanza con el mensaje
 * en castellano que puso la función.
 *
 * supabase-js, ante un 4xx/5xx, devuelve un FunctionsHttpError cuyo
 * mensaje es "Edge Function returned a non-2xx status code": inútil para el
 * dueño. El texto real ("Ese plan no existe")
 * viene en el JSON de la respuesta.
 */
export async function invokeFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg: string | null = null;
    if (error instanceof FunctionsHttpError) {
      try {
        const payload = await error.context.json();
        if (payload?.error) msg = String(payload.error);
      } catch { /* cuerpo que no es JSON: se usa el mensaje genérico */ }
    }
    if (msg) throw new Error(msg);
    throw new Error('No pudimos conectar con el servidor. Revisá tu internet y probá de nuevo.');
  }
  return data as T;
}

/** Mensaje legible de cualquier error. */
export function errMsg(err: unknown, fallback = 'Algo salió mal'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return fallback;
}

// ------------------------------------------------------------
// Fotos
// ------------------------------------------------------------

/**
 * Achica y recorta una foto antes de subirla.
 *
 * Una foto de celular pesa 3-8 MB y mide 4000 px: el bucket corta a 5 MB y,
 * aunque entrara, en 4G de Catamarca tarda una eternidad en subir y en
 * bajar para cada cliente que la mira. A 1600 px en JPEG 0,85 queda en
 * 200-400 KB y se ve igual en cualquier pantalla de teléfono.
 *
 * `aspect` (ancho/alto) recorta al centro: 1 para publicaciones, 9/16 para
 * historias. Recortar acá y no con CSS hace que lo que ve el cliente sea
 * exactamente lo que el dueño vio en la vista previa.
 */
export async function prepareImage(
  source: Blob,
  { maxSide = 1600, aspect, quality = 0.85 }: { maxSide?: number; aspect?: number; quality?: number } = {},
): Promise<Blob> {
  const img = await loadImage(source);
  const sw = img.width;
  const sh = img.height;

  // Recorte centrado al aspecto pedido.
  let cw = sw;
  let ch = sh;
  if (aspect) {
    if (sw / sh > aspect) cw = Math.round(sh * aspect);
    else ch = Math.round(sw / aspect);
  }
  const cx = Math.round((sw - cw) / 2);
  const cy = Math.round((sh - ch) / 2);

  const scale = Math.min(1, maxSide / Math.max(cw, ch));
  const w = Math.max(1, Math.round(cw * scale));
  const h = Math.max(1, Math.round(ch * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Tu navegador no pudo procesar la foto');
  // Fondo blanco: un PNG con transparencia pasado a JPEG quedaba negro.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img.el, cx, cy, cw, ch, 0, 0, w, h);
  img.release();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo comprimir la foto'))),
      'image/jpeg',
      quality,
    );
  });
}

async function loadImage(source: Blob): Promise<{ el: CanvasImageSource; width: number; height: number; release: () => void }> {
  // createImageBitmap respeta la orientación EXIF: con <img> + canvas las
  // fotos verticales de algunos Android salían acostadas.
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(source, { imageOrientation: 'from-image' });
      return { el: bmp, width: bmp.width, height: bmp.height, release: () => bmp.close() };
    } catch { /* Safari viejo o formato raro (HEIC): se prueba con <img> */ }
  }
  const url = URL.createObjectURL(source);
  try {
    const el = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('No pudimos abrir esa foto. Probá con otra (JPG o PNG).'));
      i.src = url;
    });
    return { el, width: el.naturalWidth, height: el.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/**
 * Sube al bucket público del negocio y devuelve la URL pública.
 * La carpeta tiene que ser el id del negocio: la policy de storage
 * (025) solo deja subir ahí a su dueño.
 */
export async function uploadBusinessMedia(
  businessId: string,
  blob: Blob,
  prefix: string,
  // Los videos (031) se suben tal cual: su extensión y su tipo, no JPEG.
  { ext = 'jpg', contentType = 'image/jpeg' }: { ext?: string; contentType?: string } = {},
): Promise<string> {
  const rand = Math.random().toString(36).slice(2, 8);
  const path = `${businessId}/${prefix}-${Date.now()}-${rand}.${ext}`;
  const { error } = await supabase.storage
    .from('business-media')
    .upload(path, blob, { contentType, cacheControl: '31536000', upsert: false });
  if (error) throw new Error(error.message || (contentType.startsWith('video/') ? 'No se pudo subir el video' : 'No se pudo subir la foto'));
  return supabase.storage.from('business-media').getPublicUrl(path).data.publicUrl;
}

// ------------------------------------------------------------
// Fechas
// ------------------------------------------------------------

/** "hace 3 min", "hace 2 h", "ayer"… para tarjetas que se miran de reojo. */
export function haceCuanto(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const diff = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'recién';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}

export function fechaLarga(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' });
}
