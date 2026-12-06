/**
 * Compresión de video en el navegador, antes de subir.
 *
 * Los videos viven 24 h (034) y el bucket corta a 10 MB: la idea es que
 * entren muchos videos cortos en poco espacio. El objetivo es ~720p a
 * ~1 Mbps, unos 4 MB por cada 30 s.
 *
 * - Lo que graba la cámara de la app ya sale así (CamaraCaptura pide 720p y
 *   graba a VIDEO_BPS): no se toca.
 * - Lo que viene de la galería o de la cámara del teléfono suele ser 1080p
 *   o 4K a 10-20 Mbps. Si pesa más de UMBRAL_BYTES o pasa de 720p, se
 *   recodifica: se reproduce en un <video> escondido, cada cuadro se dibuja
 *   en un canvas achicado y se graba canvas.captureStream() + la pista de
 *   audio con MediaRecorder. Va en tiempo real (30 s de video tardan ~30 s),
 *   por eso informa el progreso y se puede cancelar.
 *
 * Sin captureStream/MediaRecorder (navegadores viejos) se sube el original
 * si entra en los 10 MB; si no, un error claro.
 */

import { VIDEO_MAX_BYTES, VIDEO_MAX_MB, formatoVideo, tipoBase } from './media';

/** Bitrate de video al grabar o recomprimir (~1 Mbps). */
export const VIDEO_BPS = 1_000_000;
/** Bitrate de audio al grabar o recomprimir. */
export const AUDIO_BPS = 64_000;
/** Lado largo y lado corto máximos (720p). */
export const MAX_LADO_LARGO = 1280;
export const MAX_LADO_CORTO = 720;
/** Cuadros por segundo de la recompresión. */
export const FPS = 30;
/** Más que esto se recomprime aunque ya sea 720p. */
export const UMBRAL_BYTES = 3 * 1024 * 1024;

/** Orden de preferencia: MP4 lo reproducen todos (iPhone incluido). */
const MIMES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

/** El primer formato que el MediaRecorder de este navegador sabe grabar ('' = el suyo). */
export function elegirMimeVideo(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return MIMES.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) ?? '';
}

/** Tipo con el que se guarda lo grabado: el contenedor, sin códecs. */
export function tipoGrabado(mime: string): string {
  const t = tipoBase(mime || 'video/mp4');
  return t === 'video/x-matroska' ? 'video/webm' : t;
}

export function extDeTipo(tipo: string): string {
  return tipo === 'video/webm' ? 'webm' : tipo === 'video/quicktime' ? 'mov' : 'mp4';
}

/**
 * Tamaño de salida: lado largo ≤ 1280 y lado corto ≤ 720, sin agrandar y
 * en números pares (los códecs H.264/VP9 los piden pares).
 */
export function dimensionesDestino(
  ancho: number,
  alto: number,
  maxLargo = MAX_LADO_LARGO,
  maxCorto = MAX_LADO_CORTO,
): { ancho: number; alto: number } {
  if (!(ancho > 0) || !(alto > 0)) return { ancho: 0, alto: 0 };
  const largo = Math.max(ancho, alto);
  const corto = Math.min(ancho, alto);
  const escala = Math.min(1, maxLargo / largo, maxCorto / corto);
  const par = (n: number) => Math.max(2, Math.floor((n * escala) / 2) * 2);
  return { ancho: par(ancho), alto: par(alto) };
}

/** ¿Hay que recomprimirlo? Pesa más de ~3 MB o pasa de 720p. */
export function necesitaCompresion(bytes: number, ancho: number, alto: number): boolean {
  if (bytes > UMBRAL_BYTES) return true;
  return Math.max(ancho, alto) > MAX_LADO_LARGO || Math.min(ancho, alto) > MAX_LADO_CORTO;
}

/** ¿Este navegador puede recomprimir? Hace falta canvas.captureStream y MediaRecorder. */
export function puedeComprimir(): boolean {
  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') return false;
  const c = document.createElement('canvas') as HTMLCanvasElement & { captureStream?: unknown };
  return typeof c.captureStream === 'function';
}

/** La cancelación del usuario: no es un error que haya que mostrar. */
export class CompresionCancelada extends Error {
  constructor() {
    super('Compresión cancelada');
    this.name = 'CompresionCancelada';
  }
}

export interface OpcionesCompresion {
  /** 0..1 a medida que avanza. */
  onProgreso?: (p: number) => void;
  signal?: AbortSignal;
  /** Corta la recompresión acá (el video ya se validó; es un seguro). */
  maxSegundos?: number;
}

export interface VideoPreparado {
  file: File;
  /** true si se recomprimió (false = se sube el original). */
  comprimido: boolean;
  /** Se recomprimió sin poder conservar el sonido. */
  sinSonido: boolean;
}

type ElementoConCaptura = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

/** Ancho, alto y duración de un video (metadatos; no lo baja entero). */
function leerMetadatos(file: Blob, timeoutMs = 8000): Promise<{ ancho: number; alto: number; duracion: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let listo = false;
    const fin = (r: { ancho: number; alto: number; duracion: number } | Error) => {
      if (listo) return;
      listo = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      if (r instanceof Error) reject(r); else resolve(r);
    };
    const timer = setTimeout(() => fin(new Error('No pudimos leer ese video. Probá con otro.')), timeoutMs);
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    v.onloadedmetadata = () => fin({ ancho: v.videoWidth, alto: v.videoHeight, duracion: v.duration });
    v.onerror = () => fin(new Error('No pudimos leer ese video. Probá con otro.'));
    v.src = url;
  });
}

/**
 * Recodifica un video a ≤720p y ~1 Mbps. Tarda lo que dura el video.
 * Rechaza con CompresionCancelada si se aborta.
 */
export async function comprimirVideo(
  file: Blob,
  { onProgreso, signal, maxSegundos }: OpcionesCompresion = {},
): Promise<{ file: File; sinSonido: boolean }> {
  if (!puedeComprimir()) throw new Error('Tu navegador no puede comprimir videos.');
  if (signal?.aborted) throw new CompresionCancelada();

  const url = URL.createObjectURL(file);
  const video = document.createElement('video') as ElementoConCaptura;
  // Mudo para que nadie lo escuche y el navegador lo deje arrancar solo; la
  // pista de audio se toma igual con captureStream (mutear el elemento no
  // silencia lo capturado).
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-hidden', 'true');
  // En el DOM pero invisible: iOS no decodifica cuadros de un <video> suelto.
  Object.assign(video.style, {
    position: 'fixed', left: '-10px', top: '0', width: '2px', height: '2px',
    opacity: '0', pointerEvents: 'none',
  });
  document.body.appendChild(video);

  const canvas = document.createElement('canvas') as HTMLCanvasElement & { captureStream: (fps?: number) => MediaStream };
  let raf = 0;
  let vfc = 0;
  let vigia = 0;
  let recorder: MediaRecorder | null = null;
  let canvasStream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  const pistas: MediaStreamTrack[] = [];

  const limpiar = () => {
    cancelAnimationFrame(raf);
    clearInterval(vigia);
    video.onpause = null;
    const conVfc = video as HTMLVideoElement & { cancelVideoFrameCallback?: (h: number) => void };
    if (vfc && conVfc.cancelVideoFrameCallback) conVfc.cancelVideoFrameCallback(vfc);
    try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch { /* ya parado */ }
    canvasStream?.getTracks().forEach((t) => t.stop());
    pistas.forEach((t) => t.stop());
    void audioCtx?.close().catch(() => undefined);
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('No pudimos leer ese video. Probá con otro.'));
      video.src = url;
    });
    if (signal?.aborted) throw new CompresionCancelada();

    const { ancho, alto } = dimensionesDestino(video.videoWidth, video.videoHeight);
    if (!ancho || !alto) throw new Error('No pudimos leer ese video. Probá con otro.');
    canvas.width = ancho;
    canvas.height = alto;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Tu navegador no pudo procesar el video.');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, ancho, alto);

    canvasStream = canvas.captureStream(FPS);
    const salida = new MediaStream(canvasStream.getVideoTracks());

    // Duración: los WebM de Chrome a veces dicen Infinity hasta el final.
    const durMeta = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : NaN;
    const tope = maxSegundos ? maxSegundos + 0.5 : Infinity;
    const durTotal = Math.min(Number.isFinite(durMeta) ? durMeta : Infinity, tope);

    // Arranca la reproducción (mudo: no necesita gesto del usuario).
    await video.play();
    if (signal?.aborted) throw new CompresionCancelada();

    // Audio: captureStream del elemento (Chrome, Firefox); si no existe
    // (Safari), por Web Audio. Si no hay forma, sale mudo y se avisa.
    let sinSonido = false;
    const captura = video.captureStream ?? video.mozCaptureStream;
    if (captura) {
      try {
        const s = captura.call(video);
        // Las pistas aparecen recién al reproducir, a veces un instante
        // después: se esperan un poco, porque MediaRecorder no acepta pistas
        // nuevas una vez que arrancó. Un video sin audio no tiene ninguna, y
        // eso no es "perder el sonido".
        if (!s.getAudioTracks().length) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 500);
            s.addEventListener('addtrack', (ev) => {
              if (ev.track.kind === 'audio') { clearTimeout(t); resolve(); }
            });
          });
        }
        const audio = s.getAudioTracks();
        s.getTracks().forEach((t) => pistas.push(t));
        if (audio.length) {
          // Por Web Audio y no la pista cruda: si el audio del original se
          // corta antes que la imagen (pasa seguido), la pista capturada
          // termina y MediaRecorder deja de escribir también el video. La
          // salida de un MediaStreamDestination no termina nunca: sigue en
          // silencio. Si el contexto no arranca (sin gesto del usuario), se
          // usa la pista cruda.
          let conectado = false;
          const AC = window.AudioContext
            ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AC) {
            try {
              audioCtx = new AC();
              await audioCtx.resume().catch(() => undefined);
              if (audioCtx.state === 'running') {
                const destino = audioCtx.createMediaStreamDestination();
                audioCtx.createMediaStreamSource(new MediaStream(audio)).connect(destino);
                destino.stream.getAudioTracks().forEach((t) => { salida.addTrack(t); pistas.push(t); });
                conectado = true;
              }
            } catch { conectado = false; }
          }
          if (!conectado) audio.forEach((t) => salida.addTrack(t));
        }
      } catch { sinSonido = true; }
    } else {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        try {
          audioCtx = new AC();
          const fuente = audioCtx.createMediaElementSource(video);
          const destino = audioCtx.createMediaStreamDestination();
          fuente.connect(destino);
          // Con Web Audio el elemento tiene que sonar para el grafo, pero
          // como no se conecta a los parlantes no se escucha nada.
          video.muted = false;
          await audioCtx.resume().catch(() => undefined);
          destino.stream.getAudioTracks().forEach((t) => { salida.addTrack(t); pistas.push(t); });
          if (audioCtx.state !== 'running') sinSonido = true;
        } catch { sinSonido = true; video.muted = true; }
      } else {
        sinSonido = true;
      }
    }

    // El primer cuadro dibujado se vuelve al principio: se perdió un
    // instante esperando el play.
    try { video.currentTime = 0; } catch { /* no deja saltar */ }

    const mime = elegirMimeVideo();
    try {
      recorder = new MediaRecorder(salida, {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: VIDEO_BPS,
        audioBitsPerSecond: AUDIO_BPS,
      });
    } catch {
      recorder = new MediaRecorder(salida, { videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS });
    }
    const rec = recorder;
    const chunks: Blob[] = [];
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };

    const dibujar = () => {
      if (video.readyState >= 2) ctx.drawImage(video, 0, 0, ancho, alto);
      const t = video.currentTime;
      if (Number.isFinite(durTotal) && durTotal > 0) onProgreso?.(Math.min(0.99, t / durTotal));
      if (t >= tope && rec.state === 'recording') rec.stop();
    };
    const conVfc = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof conVfc.requestVideoFrameCallback === 'function') {
      // Un dibujo por cuadro decodificado, ni más ni menos.
      const paso = () => { dibujar(); vfc = conVfc.requestVideoFrameCallback!(paso); };
      vfc = conVfc.requestVideoFrameCallback(paso);
    } else {
      const paso = () => { dibujar(); raf = requestAnimationFrame(paso); };
      raf = requestAnimationFrame(paso);
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      const onAbort = () => reject(new CompresionCancelada());
      signal?.addEventListener('abort', onAbort, { once: true });
      rec.onstop = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve(new Blob(chunks, { type: tipoGrabado(rec.mimeType || mime) }));
      };
      rec.onerror = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error('No se pudo comprimir el video.'));
      };
      const parar = () => { try { if (rec.state === 'recording') rec.stop(); } catch { /* ya parado */ } };
      video.onended = parar;
      video.onerror = () => reject(new Error('No pudimos leer ese video. Probá con otro.'));
      // Safari pausa un video al que se le saca el mudo sin gesto del
      // usuario: se sigue mudo antes que quedar colgado.
      video.onpause = () => {
        if (video.ended || signal?.aborted || rec.state !== 'recording') return;
        if (!video.muted) { video.muted = true; sinSonido = true; }
        void video.play().catch(() => undefined);
      };
      // Si el video deja de avanzar (decodificador trabado, pestaña en
      // segundo plano), no se espera para siempre.
      let ultimo = -1;
      let quieto = 0;
      vigia = window.setInterval(() => {
        if (video.currentTime !== ultimo) { ultimo = video.currentTime; quieto = 0; return; }
        if (++quieto >= 10) {
          parar();
          reject(new Error('El video dejó de avanzar mientras se comprimía. Probá de nuevo con la pantalla prendida.'));
        }
      }, 1000);
      rec.start(1000);
    });

    if (!blob.size) throw new Error('No se pudo comprimir el video.');
    onProgreso?.(1);
    const tipo = blob.type || 'video/mp4';
    return {
      file: new File([blob], `video-${Date.now()}.${extDeTipo(tipo)}`, { type: tipo }),
      sinSonido,
    };
  } finally {
    limpiar();
  }
}

/**
 * Deja un video listo para subir: decide si hay que recomprimirlo, lo
 * recomprime y aplica el tope duro de 10 MB. Devuelve un mensaje de error
 * en español (Error) si no se puede subir.
 *
 * `yaComprimido`: lo grabó la cámara de la app a 720p y VIDEO_BPS; solo se
 * mira el tope.
 */
export async function prepararVideo(
  file: File,
  { yaComprimido = false, ...opts }: OpcionesCompresion & { yaComprimido?: boolean } = {},
): Promise<VideoPreparado> {
  const tooBig = () => new Error(
    `El video pesa demasiado (el máximo es ${VIDEO_MAX_MB} MB). Probá con uno más corto.`,
  );
  if (yaComprimido) {
    if (file.size > VIDEO_MAX_BYTES) throw tooBig();
    return { file, comprimido: false, sinSonido: false };
  }

  const formatoOk = !!formatoVideo(file);
  let meta: { ancho: number; alto: number } | null = null;
  try { meta = await leerMetadatos(file); } catch { meta = null; }
  const hace = !formatoOk || !meta || necesitaCompresion(file.size, meta.ancho, meta.alto);
  if (!hace) return { file, comprimido: false, sinSonido: false };

  if (!puedeComprimir()) {
    if (!formatoOk) throw new Error('Ese formato de video no se puede subir. Probá con uno MP4.');
    if (file.size > VIDEO_MAX_BYTES) {
      throw new Error(
        `Este video pesa más de ${VIDEO_MAX_MB} MB y tu navegador no puede achicarlo. ` +
        'Grabalo con la cámara de Pintó o elegí uno más corto.',
      );
    }
    return { file, comprimido: false, sinSonido: false };
  }
  if (!meta) throw new Error('No pudimos leer ese video. Probá con otro.');

  const r = await comprimirVideo(file, opts);
  // Si el original ya entraba y salió más liviano que lo recomprimido (un
  // video chico y de bitrate bajo), se sube el original. También si la
  // recompresión perdió el sonido y el original entra en el tope.
  if (formatoOk && file.size <= VIDEO_MAX_BYTES && (r.file.size >= file.size || r.sinSonido)) {
    return { file, comprimido: false, sinSonido: false };
  }
  if (r.file.size > VIDEO_MAX_BYTES) throw tooBig();
  return { file: r.file, comprimido: true, sinSonido: r.sinSonido };
}
