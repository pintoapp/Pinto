/**
 * Utilidades de fotos y videos compartidas por la cámara, las pantallas que
 * suben y las que muestran publicaciones.
 *
 * Contrato con la base (031): `media_type` ('image' | 'video') en
 * business_posts y plan_photos; los buckets business-media y plan-photos
 * aceptan JPEG/PNG/WebP y MP4/WebM/QuickTime. Desde la 034 el tope es de
 * 10 MB y todo video vence a las 24 h (`expires_at`) y se borra con su
 * archivo: la app lo comprime antes de subir (comprimirVideo.ts).
 */

export type MediaKind = 'image' | 'video';

/** Tope del bucket (034): 10 MB. */
export const VIDEO_MAX_MB = 10;
export const VIDEO_MAX_BYTES = VIDEO_MAX_MB * 1024 * 1024;

/** Lo que aceptan los buckets de video. Cualquier otra cosa la rechaza Storage. */
const TIPOS_VIDEO = ['video/mp4', 'video/webm', 'video/quicktime'] as const;

const EXT_VIDEO = /\.(mp4|m4v|mov|webm)(?:[?#]|$)/i;

/**
 * ¿Es un video? Manda `media_type`; si no viene (las funciones posts_feed()
 * y stories_bar() de 025 no lo devuelven) se mira la extensión del archivo,
 * que la app siempre sube con la extensión que corresponde.
 */
export function esVideo(mediaType?: string | null, url?: string | null): boolean {
  if (mediaType === 'video') return true;
  if (mediaType === 'image') return false;
  return !!url && EXT_VIDEO.test(url);
}

/** 'video/mp4;codecs=avc1' → 'video/mp4'. */
export function tipoBase(type: string): string {
  return type.split(';')[0].trim().toLowerCase();
}

/** Foto, video o ninguna de las dos (por tipo, y si viene vacío por nombre). */
export function kindDeArchivo(file: File): MediaKind | null {
  const t = file.type.toLowerCase();
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('image/')) return 'image';
  if (/\.(mp4|m4v|mov|webm)$/i.test(file.name)) return 'video';
  if (/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name)) return 'image';
  return null;
}

/**
 * Tipo MIME y extensión con los que se sube un video, o null si el bucket no
 * lo acepta. Algunos Android mandan el tipo vacío: se deduce del nombre.
 */
export function formatoVideo(file: File): { contentType: string; ext: string } | null {
  let t = tipoBase(file.type || '');
  if (t === 'video/x-matroska') t = 'video/webm';
  if (!t) {
    if (/\.(mp4|m4v)$/i.test(file.name)) t = 'video/mp4';
    else if (/\.mov$/i.test(file.name)) t = 'video/quicktime';
    else if (/\.webm$/i.test(file.name)) t = 'video/webm';
  }
  if (!(TIPOS_VIDEO as readonly string[]).includes(t)) return null;
  const ext = t === 'video/webm' ? 'webm' : t === 'video/quicktime' ? 'mov' : 'mp4';
  return { contentType: t, ext };
}

/**
 * Duración de un video en segundos. NaN si no se pudo saber a tiempo;
 * rechaza si el navegador no puede leerlo.
 *
 * Los WebM que graba Chrome no traen la duración en la cabecera (sale
 * Infinity): el truco conocido es pedir un salto al final y esperar a que
 * el navegador la calcule.
 */
export function duracionVideo(file: Blob, timeoutMs = 8000): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let listo = false;
    const fin = (d: number | Error) => {
      if (listo) return;
      listo = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      if (d instanceof Error) reject(d); else resolve(d);
    };
    const timer = setTimeout(() => fin(NaN), timeoutMs);
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    v.onloadedmetadata = () => {
      if (Number.isFinite(v.duration)) { fin(v.duration); return; }
      v.ondurationchange = () => { if (Number.isFinite(v.duration)) fin(v.duration); };
      v.ontimeupdate = () => { if (Number.isFinite(v.duration)) fin(v.duration); };
      try { v.currentTime = 1e7; } catch { fin(NaN); }
    };
    v.onerror = () => fin(new Error('No pudimos leer ese video. Probá con otro.'));
    v.src = url;
  });
}

/**
 * Valida un video antes de subirlo. Devuelve el mensaje de error para el
 * usuario, o null si está bien.
 *
 * `chequearDuracion: false` para lo que grabó la propia cámara, que ya corta
 * al llegar al máximo (y cuyos WebM no siempre informan duración).
 */
export async function validarVideo(
  file: File,
  maxSegundos: number,
  {
    chequearDuracion = true,
    chequearFormato = true,
    chequearPeso = true,
  }: {
    chequearDuracion?: boolean;
    /** false antes de comprimir: el video recomprimido sale en MP4/WebM. */
    chequearFormato?: boolean;
    /** false antes de comprimir: el tope se mira sobre el comprimido. */
    chequearPeso?: boolean;
  } = {},
): Promise<string | null> {
  if (chequearFormato && !formatoVideo(file)) return 'Ese formato de video no se puede subir. Probá con uno MP4.';
  if (chequearPeso && file.size > VIDEO_MAX_BYTES) return `El video puede pesar hasta ${VIDEO_MAX_MB} MB`;
  if (!chequearDuracion) return null;
  try {
    const d = await duracionVideo(file);
    // Medio segundo de tolerancia: los videos "de 30 s" suelen durar 30,2.
    if (Number.isFinite(d) && d > maxSegundos + 0.5) return `El video puede durar hasta ${maxSegundos} segundos`;
  } catch (e) {
    return e instanceof Error ? e.message : 'No pudimos leer ese video. Probá con otro.';
  }
  return null;
}

/** "12,4 MB" para el texto de subida. */
export function pesoLegible(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toLocaleString('es-AR', { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * URL para miniaturas de video: `#t=0.1` hace que Safari dibuje el primer
 * cuadro con preload="metadata" (sin eso la miniatura queda negra en iPhone).
 */
export function urlMiniatura(url: string): string {
  return url.includes('#') ? url : `${url}#t=0.1`;
}

// ------------------------------------------------------------
// Videos de 24 h (034)
// ------------------------------------------------------------

/** Cuánto vive un video desde que se sube (034). */
export const VIDEO_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Momento (ms) en que vence un video: `expires_at`, y si no vino (filas
 * viejas o una consulta que no lo trae) `created_at` + 24 h. null si no
 * hay con qué calcularlo.
 */
export function venceVideo(expiresAt?: string | null, createdAt?: string | null): number | null {
  const e = expiresAt ? new Date(expiresAt).getTime() : NaN;
  if (Number.isFinite(e)) return e;
  const c = createdAt ? new Date(createdAt).getTime() : NaN;
  return Number.isFinite(c) ? c + VIDEO_TTL_MS : null;
}

/**
 * ¿Ya venció? Solo los videos vencen: una foto nunca. Se usa para esconder
 * del lado del cliente lo que el barrido de la base (cada 15 min) todavía
 * no borró, así nada apunta a un archivo que ya no está.
 */
export function videoVencido(
  item: { media_type?: string | null; expires_at?: string | null; created_at?: string | null },
  url: string | null | undefined,
  ahora = Date.now(),
): boolean {
  if (!esVideo(item.media_type, url)) return false;
  const v = venceVideo(item.expires_at, item.created_at);
  return v != null && v <= ahora;
}

/** "18 h", "45 min": lo que le queda a un video. '' si ya venció. */
export function tiempoRestante(venceMs: number, ahora = Date.now()): string {
  const ms = venceMs - ahora;
  if (ms <= 0) return '';
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.ceil(ms / 3_600_000)} h`;
}
