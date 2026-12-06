'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Check, Images, RotateCcw, SwitchCamera, X } from 'lucide-react';
import {
  VIDEO_MAX_BYTES, VIDEO_MAX_MB, kindDeArchivo, validarVideo,
  type MediaKind,
} from './media';
import {
  AUDIO_BPS, CompresionCancelada, FPS, MAX_LADO_CORTO, MAX_LADO_LARGO, VIDEO_BPS,
  elegirMimeVideo, extDeTipo, prepararVideo, puedeComprimir, tipoGrabado,
} from './comprimirVideo';

type Facing = 'user' | 'environment';

export interface CamaraCapturaProps {
  open: boolean;
  onClose: () => void;
  /** Se llama al tocar "Usar"; después la cámara se cierra sola (onClose). */
  onCapture: (file: File, kind: MediaKind) => void;
  /** Mantener apretado graba video y la galería ofrece videos. */
  allowVideo?: boolean;
  /** Tope de duración del video (default 30 s). */
  maxVideoSeconds?: number;
  /** Cámara con la que arranca (default la de atrás). */
  facing?: Facing;
  title?: string;
}

/** Más que esto apretado es "mantener" (video), menos es "tocar" (foto). */
const HOLD_MS = 280;
const RADIO = 38;
const CIRC = 2 * Math.PI * RADIO;

function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

/** `camara`: lo grabó esta pantalla (ya sale a 720p y ~1 Mbps). */
type Vista = { file: File; kind: MediaKind; url: string; origen: 'camara' | 'archivo' };

/**
 * Cámara a pantalla completa, como la de Instagram.
 *
 * Tocar el disparador saca una foto; mantenerlo apretado graba video (si la
 * pantalla lo permite) con un anillo de progreso que corta solo en
 * `maxVideoSeconds`. Abajo a la izquierda, la galería. Después de sacar o
 * elegir algo se muestra la vista previa con "Repetir" y "Usar".
 *
 * Si getUserMedia no existe o el permiso está denegado (pasa seguido en la
 * PWA instalada de iPhone), se ofrece la cámara nativa del teléfono con
 * <input capture> y la galería: nunca queda una pantalla negra sin salida.
 *
 * Se monta en un portal sobre el body: dentro de una hoja con transform un
 * `position: fixed` quedaría encerrado en la hoja.
 */
export function CamaraCaptura({
  open,
  onClose,
  onCapture,
  allowVideo = false,
  maxVideoSeconds = 30,
  facing: facingInicial = 'environment',
  title,
}: CamaraCapturaProps) {
  const [estado, setEstado] = useState<'iniciando' | 'live' | 'fallback'>('iniciando');
  const [facing, setFacing] = useState<Facing>(facingInicial);
  const [listo, setListo] = useState(false);
  const [grabando, setGrabando] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const [vista, setVista] = useState<Vista | null>(null);
  const [aviso, setAviso] = useState('');
  const [revisando, setRevisando] = useState(false);
  const [puedeGrabar, setPuedeGrabar] = useState(false);
  /** Progreso (0..1) de la compresión del video elegido; null = no comprime. */
  const [comprimiendo, setComprimiendo] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const cerrarRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const galeriaRef = useRef<HTMLInputElement>(null);
  const nativaRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pedidoRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const descartarRef = useRef(false);
  const inicioRef = useRef(0);
  const holdRef = useRef<number | null>(null);
  const apretandoRef = useRef(false);
  const vistaRef = useRef<Vista | null>(null);
  vistaRef.current = vista;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const accept = allowVideo ? 'image/*,video/*' : 'image/*';
  const videoSoportado = allowVideo && typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined';

  // ── Stream ──

  const detenerStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setListo(false);
  }, []);

  const detenerGrabacion = useCallback((descartar = false) => {
    const rec = recorderRef.current;
    if (!rec) return;
    descartarRef.current = descartar;
    recorderRef.current = null;
    try { if (rec.state !== 'inactive') rec.stop(); } catch { /* ya estaba parado */ }
    if (descartar) setGrabando(false);
  }, []);

  const iniciarCamara = useCallback(async (cara: Facing) => {
    const pedido = ++pedidoRef.current;
    detenerStream();
    setAviso('');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setEstado('fallback');
      return;
    }
    setEstado((e) => (e === 'live' ? 'live' : 'iniciando'));
    // Con video, 720p a 30 cuadros como mucho: los videos viven 24 h y
    // tienen que pesar poco (~4 MB cada 30 s). Solo fotos: 1080p, que la
    // foto sale de este mismo cuadro.
    const vertical = typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
    const video: MediaTrackConstraints = videoSoportado
      ? {
        facingMode: { ideal: cara },
        width: { ideal: vertical ? MAX_LADO_CORTO : MAX_LADO_LARGO },
        height: { ideal: vertical ? MAX_LADO_LARGO : MAX_LADO_CORTO },
        frameRate: { ideal: FPS, max: FPS },
      }
      : { facingMode: { ideal: cara }, width: { ideal: 1920 }, height: { ideal: 1080 } };
    // Si la cámara no acepta el tope de cuadros, se pide sin restricciones finas.
    const laxo: MediaTrackConstraints = { facingMode: { ideal: cara } };
    let stream: MediaStream | null = null;
    let conAudio = false;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: videoSoportado });
      conAudio = videoSoportado;
    } catch {
      // Sin permiso de micrófono (o sin micrófono) igual se puede sacar fotos
      // y grabar video mudo.
      if (videoSoportado) {
        try { stream = await navigator.mediaDevices.getUserMedia({ video, audio: false }); } catch { stream = null; }
      }
      if (!stream) {
        try { stream = await navigator.mediaDevices.getUserMedia({ video: laxo, audio: false }); } catch { stream = null; }
      }
    }
    if (pedido !== pedidoRef.current) { stream?.getTracks().forEach((t) => t.stop()); return; }
    if (!stream) { setEstado('fallback'); return; }
    streamRef.current = stream;
    setPuedeGrabar(videoSoportado);
    if (videoSoportado && !conAudio) setAviso('Sin permiso de micrófono: los videos van a salir sin sonido.');
    const el = videoRef.current;
    if (el) {
      el.srcObject = stream;
      void el.play().catch(() => undefined);
    }
    setEstado('live');
  }, [detenerStream, videoSoportado]);

  // Abrir / cerrar: todo vuelve a cero y las pistas se apagan siempre (si
  // no, el indicador verde de la cámara queda prendido).
  useEffect(() => {
    if (!open) return;
    setFacing(facingInicial);
    setEstado('iniciando');
    setVista(null);
    setAviso('');
    setGrabando(false);
    setSegundos(0);
    void iniciarCamara(facingInicial);
    const pedidos = pedidoRef;
    return () => {
      // Invalida un getUserMedia en vuelo: si resuelve después de cerrar,
      // apaga sus pistas en vez de dejar la cámara prendida.
      pedidos.current++;
      abortRef.current?.abort();
      abortRef.current = null;
      setComprimiendo(null);
      detenerGrabacion(true);
      detenerStream();
      if (holdRef.current) { clearTimeout(holdRef.current); holdRef.current = null; }
      if (vistaRef.current) URL.revokeObjectURL(vistaRef.current.url);
      setVista(null);
    };
    // Solo al abrir/cerrar: el cambio de cámara lo maneja girar().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Al volver de otra app, iOS suele haber cortado la cámara: se reabre.
  useEffect(() => {
    if (!open) return;
    const onVis = () => {
      if (document.hidden) {
        if (recorderRef.current) detenerGrabacion(false);
        return;
      }
      const viva = streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live');
      if (estado === 'live' && !viva) void iniciarCamara(facing);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [open, estado, facing, iniciarCamara, detenerGrabacion]);

  // Teclado (Escape, foco atrapado) y scroll del fondo bloqueado. En captura
  // sobre window: así el Escape no cierra también la hoja de atrás.
  useEffect(() => {
    if (!open) return;
    const previo = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focos = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])',
        )).filter((el) => el.offsetParent !== null);
        if (!focos.length) return;
        const primero = focos[0];
        const ultimo = focos[focos.length - 1];
        if (e.shiftKey && document.activeElement === primero) { e.preventDefault(); ultimo.focus(); }
        else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primero.focus(); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => cerrarRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prev;
      previo?.focus?.();
    };
  }, [open]);

  // Anillo y segundos mientras graba; corta solo al llegar al máximo.
  useEffect(() => {
    if (!grabando) return;
    let raf = 0;
    const paso = () => {
      const ms = performance.now() - inicioRef.current;
      const p = Math.min(1, ms / (maxVideoSeconds * 1000));
      if (ringRef.current) ringRef.current.style.strokeDashoffset = String(CIRC * (1 - p));
      setSegundos(Math.floor(ms / 1000));
      if (p >= 1) { detenerGrabacion(false); return; }
      raf = requestAnimationFrame(paso);
    };
    raf = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(raf);
  }, [grabando, maxVideoSeconds, detenerGrabacion]);

  // ── Captura ──

  const mostrarVista = useCallback((file: File, kind: MediaKind, origen: Vista['origen'] = 'archivo') => {
    setVista((v) => {
      if (v) URL.revokeObjectURL(v.url);
      return { file, kind, url: URL.createObjectURL(file), origen };
    });
  }, []);

  const sacarFoto = useCallback(() => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    setAviso('');
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) { setAviso('Tu teléfono no pudo sacar la foto. Probá con la galería.'); return; }
    // La frontal se ve espejada en la vista previa: la foto sale igual a lo
    // que se vio, como en todas las apps de cámara.
    if (facing === 'user') { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    try { navigator.vibrate?.(15); } catch { /* sin vibración */ }
    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) { setAviso('No se pudo sacar la foto. Probá de nuevo.'); return; }
      mostrarVista(new File([blob], `foto-${Date.now()}.jpg`, { type: 'image/jpeg' }), 'image', 'camara');
    }, 'image/jpeg', 0.9);
  }, [facing, mostrarVista]);

  const empezarGrabacion = useCallback(() => {
    const stream = streamRef.current;
    if (!stream || recorderRef.current) return;
    setAviso('');
    const mime = elegirMimeVideo();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, {
        ...(mime ? { mimeType: mime } : {}),
        // ~1 Mbps + 64 kbps: 30 s quedan en unos 4 MB, lejos del tope de 10.
        videoBitsPerSecond: VIDEO_BPS,
        audioBitsPerSecond: AUDIO_BPS,
      });
    } catch {
      try { rec = new MediaRecorder(stream); } catch {
        setAviso('Tu teléfono no deja grabar video acá. Elegí uno de la galería.');
        return;
      }
    }
    chunksRef.current = [];
    descartarRef.current = false;
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunksRef.current.push(ev.data); };
    rec.onstop = () => {
      setGrabando(false);
      if (descartarRef.current) { chunksRef.current = []; return; }
      const tipo = tipoGrabado(rec.mimeType || mime || chunksRef.current[0]?.type || 'video/mp4');
      const blob = new Blob(chunksRef.current, { type: tipo });
      chunksRef.current = [];
      if (!blob.size) { setAviso('El video quedó vacío. Probá de nuevo.'); return; }
      if (blob.size > VIDEO_MAX_BYTES) { setAviso(`El video puede pesar hasta ${VIDEO_MAX_MB} MB`); return; }
      mostrarVista(new File([blob], `video-${Date.now()}.${extDeTipo(tipo)}`, { type: tipo }), 'video', 'camara');
    };
    try {
      rec.start(1000);
    } catch {
      setAviso('No se pudo empezar a grabar. Probá de nuevo.');
      return;
    }
    recorderRef.current = rec;
    inicioRef.current = performance.now();
    if (ringRef.current) ringRef.current.style.strokeDashoffset = String(CIRC);
    setSegundos(0);
    setGrabando(true);
    try { navigator.vibrate?.(30); } catch { /* sin vibración */ }
  }, [mostrarVista]);

  const listoParaDisparar = estado === 'live' && listo && !vista && !revisando && comprimiendo === null;

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!listoParaDisparar) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    apretandoRef.current = true;
    if (puedeGrabar) {
      holdRef.current = window.setTimeout(() => {
        holdRef.current = null;
        if (apretandoRef.current) empezarGrabacion();
      }, HOLD_MS);
    }
  };
  const soltar = (cancelado: boolean) => {
    if (!apretandoRef.current) return;
    apretandoRef.current = false;
    if (holdRef.current) {
      clearTimeout(holdRef.current);
      holdRef.current = null;
      if (!cancelado) sacarFoto();
    } else if (recorderRef.current) {
      detenerGrabacion(false);
    } else if (!puedeGrabar && !cancelado) {
      sacarFoto();
    }
  };

  const girar = () => {
    if (grabando) return;
    const nueva: Facing = facing === 'user' ? 'environment' : 'user';
    setFacing(nueva);
    void iniciarCamara(nueva);
  };

  // ── Galería / cámara nativa ──

  const alElegir = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAviso('');
    const kind = kindDeArchivo(file);
    if (!kind) { setAviso(allowVideo ? 'Elegí una foto o un video.' : 'Elegí una foto.'); return; }
    if (kind === 'video' && !allowVideo) { setAviso('Acá solo se pueden subir fotos.'); return; }
    if (kind === 'video') {
      setRevisando(true);
      // El peso (y el formato, si se puede recomprimir) se miran después de
      // comprimir, al tocar "Usar": un video de 60 MB de la galería entra.
      const err = await validarVideo(file, maxVideoSeconds, { chequearPeso: false, chequearFormato: !puedeComprimir() });
      setRevisando(false);
      if (err) { setAviso(err); return; }
    }
    mostrarVista(file, kind);
  };

  const repetir = () => {
    if (comprimiendo !== null) return;
    if (vista) URL.revokeObjectURL(vista.url);
    setVista(null);
    setAviso('');
    // Si la cámara se cortó mientras se miraba la vista previa, se reabre.
    if (estado === 'live' && !streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live')) {
      void iniciarCamara(facing);
    }
  };

  const usar = async () => {
    if (!vista || comprimiendo !== null) return;
    const { file, kind, origen } = vista;
    if (kind === 'image') { onCapture(file, kind); onClose(); return; }
    // Video: se comprime acá (galería / cámara del teléfono) y se aplica el
    // tope de 10 MB, así todas las pantallas que usan la cámara suben poco.
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setAviso('');
    setComprimiendo(0);
    try {
      const r = await prepararVideo(file, {
        yaComprimido: origen === 'camara',
        maxSegundos: maxVideoSeconds,
        signal: ctrl.signal,
        onProgreso: (p) => { if (!ctrl.signal.aborted) setComprimiendo(p); },
      });
      if (ctrl.signal.aborted) return;
      onCapture(r.file, 'video');
      onClose();
    } catch (e) {
      if (e instanceof CompresionCancelada || ctrl.signal.aborted) return;
      setAviso(e instanceof Error ? e.message : `El video puede pesar hasta ${VIDEO_MAX_MB} MB`);
    } finally {
      if (abortRef.current === ctrl) { abortRef.current = null; setComprimiendo(null); }
    }
  };

  const cancelarCompresion = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setComprimiendo(null);
  };

  if (!open || typeof document === 'undefined') return null;

  const hint = puedeGrabar ? 'Tocá para foto · mantené para video' : 'Tocá para sacar la foto';
  const espejo = facing === 'user';

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? 'Cámara'}
      className="fixed inset-0 z-[110] bg-black text-white flex flex-col select-none"
      style={{ touchAction: 'none' }}
    >
      {/* Vista en vivo: siempre montada mientras la cámara está abierta. */}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        onLoadedMetadata={() => setListo(true)}
        aria-hidden
        className={`absolute inset-0 w-full h-full object-cover ${estado === 'live' && !vista ? '' : 'invisible'}`}
        style={espejo ? { transform: 'scaleX(-1)' } : undefined}
      />

      {/* Arriba */}
      <div
        className="relative z-10 flex items-center gap-2 px-2 bg-gradient-to-b from-black/60 to-transparent"
        style={{ paddingTop: 'calc(0.5rem + var(--sat, 0px))' }}
      >
        <button
          ref={cerrarRef}
          type="button"
          onClick={onClose}
          aria-label="Cerrar cámara"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full active:bg-white/10"
        >
          <X size={26} />
        </button>
        <p className="flex-1 text-center text-sm font-semibold truncate">
          {grabando ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1 tabular-nums">
              <span className="w-2 h-2 rounded-full bg-white animate-pulse" aria-hidden />
              {mmss(segundos)} / {mmss(maxVideoSeconds)}
            </span>
          ) : vista ? (vista.kind === 'video' ? 'Tu video' : 'Tu foto') : (title ?? '')}
        </p>
        <span className="min-w-[44px]" aria-hidden />
      </div>
      <p className="sr-only" aria-live="polite">{grabando ? `Grabando, ${segundos} segundos` : ''}</p>

      <div className="relative flex-1 min-h-0">
        {/* Vista previa de lo sacado / elegido */}
        {vista && (
          <div className="absolute inset-0 flex items-center justify-center bg-black">
            {vista.kind === 'image' ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={vista.url} alt="Vista previa" className="max-w-full max-h-full object-contain" />
            ) : (
              <video
                src={vista.url}
                controls
                autoPlay
                playsInline
                loop
                aria-label="Vista previa del video"
                className="max-w-full max-h-full object-contain"
              />
            )}
          </div>
        )}

        {/* Sin cámara en vivo */}
        {estado === 'fallback' && !vista && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
            <Camera size={44} className="text-white/70" aria-hidden />
            <p className="text-sm text-white/85 max-w-xs" role="alert">
              No pudimos abrir la cámara. Revisá el permiso o elegí de la galería.
            </p>
            <div className="flex flex-col gap-2 w-full max-w-xs">
              <button
                type="button"
                onClick={() => nativaRef.current?.click()}
                disabled={revisando}
                className="min-h-[52px] rounded-2xl bg-white text-black font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-60"
              >
                <Camera size={18} /> Abrir cámara del teléfono
              </button>
              <button
                type="button"
                onClick={() => galeriaRef.current?.click()}
                disabled={revisando}
                className="min-h-[52px] rounded-2xl border border-white/50 text-white font-semibold flex items-center justify-center gap-2 active:bg-white/10 disabled:opacity-60"
              >
                <Images size={18} /> Elegir de la galería
              </button>
            </div>
          </div>
        )}

        {estado === 'iniciando' && !vista && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-white/70">Abriendo la cámara…</p>
        )}
      </div>

      {/* Abajo */}
      <div
        className="relative z-10 px-6 pt-4 bg-gradient-to-t from-black/70 to-transparent"
        style={{ paddingBottom: 'calc(1.25rem + var(--sab, 0px))' }}
      >
        {vista?.kind === 'video' && comprimiendo === null && !aviso && !revisando && (
          <p className="mb-3 text-center text-xs text-white/80">⏳ Los videos se borran a las 24 h.</p>
        )}
        {(aviso || revisando) && (
          <p role="status" className="mx-auto mb-3 w-fit max-w-full rounded-full bg-black/70 px-4 py-2 text-center text-sm">
            {revisando ? 'Revisando el video…' : aviso}
          </p>
        )}

        {vista && comprimiendo !== null ? (
          <div className="max-w-md mx-auto" role="status" aria-live="polite">
            <p className="text-center text-sm font-semibold tabular-nums">
              Comprimiendo video… {Math.round(comprimiendo * 100)}%
            </p>
            <div
              className="mt-2 h-2 rounded-full bg-white/20 overflow-hidden"
              role="progressbar"
              aria-label="Comprimiendo video"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(comprimiendo * 100)}
            >
              <div className="h-full bg-brand-500 transition-[width] duration-300" style={{ width: `${Math.round(comprimiendo * 100)}%` }} />
            </div>
            <p className="mt-2 text-center text-xs text-white/70">Tarda más o menos lo que dura el video. Dejá la pantalla prendida.</p>
            <button
              type="button"
              onClick={cancelarCompresion}
              className="mt-3 w-full min-h-[48px] rounded-2xl border border-white/50 font-semibold active:bg-white/10"
            >
              Cancelar
            </button>
          </div>
        ) : vista ? (
          <div className="flex gap-3 max-w-md mx-auto">
            <button
              type="button"
              onClick={repetir}
              className="flex-1 min-h-[52px] rounded-2xl border border-white/50 font-semibold flex items-center justify-center gap-2 active:bg-white/10"
            >
              <RotateCcw size={18} /> Repetir
            </button>
            <button
              type="button"
              onClick={() => void usar()}
              className="flex-1 min-h-[52px] rounded-2xl bg-brand-500 font-bold flex items-center justify-center gap-2 shadow-lg shadow-brand-500/30 active:scale-[0.98] transition"
            >
              <Check size={18} /> Usar
            </button>
          </div>
        ) : estado !== 'fallback' ? (
          <>
            <div className="flex items-center justify-between max-w-sm mx-auto">
              <button
                type="button"
                onClick={() => galeriaRef.current?.click()}
                disabled={grabando || revisando}
                aria-label={allowVideo ? 'Elegir foto o video de la galería' : 'Elegir foto de la galería'}
                className="w-14 h-14 rounded-xl border-2 border-white/80 flex items-center justify-center active:scale-95 transition disabled:opacity-40"
              >
                <Images size={24} />
              </button>

              <button
                type="button"
                onPointerDown={onPointerDown}
                onPointerUp={() => soltar(false)}
                onPointerCancel={() => soltar(true)}
                onClick={(e) => { if (e.detail === 0 && listoParaDisparar) sacarFoto(); }}
                onContextMenu={(e) => e.preventDefault()}
                disabled={!listoParaDisparar && !grabando}
                aria-label={puedeGrabar ? 'Sacar foto. Mantené apretado para grabar video' : 'Sacar foto'}
                className="relative w-[84px] h-[84px] flex items-center justify-center disabled:opacity-50"
                style={{ touchAction: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
              >
                <svg viewBox="0 0 84 84" className="absolute inset-0 w-full h-full -rotate-90" aria-hidden>
                  <circle cx="42" cy="42" r={RADIO} fill="none" stroke="rgba(255,255,255,0.9)" strokeWidth="5" />
                  {grabando && (
                    <circle
                      ref={ringRef}
                      cx="42" cy="42" r={RADIO} fill="none" stroke="#ef4444" strokeWidth="5" strokeLinecap="round"
                      strokeDasharray={CIRC} strokeDashoffset={CIRC}
                    />
                  )}
                </svg>
                <span
                  className={`block rounded-full transition-all duration-150 ${grabando ? 'w-9 h-9 bg-red-500 rounded-lg' : 'w-[64px] h-[64px] bg-white active:scale-90'}`}
                  aria-hidden
                />
              </button>

              <button
                type="button"
                onClick={girar}
                disabled={grabando || estado !== 'live'}
                aria-label={facing === 'user' ? 'Usar la cámara de atrás' : 'Usar la cámara de adelante'}
                className="w-14 h-14 rounded-full bg-white/15 flex items-center justify-center active:scale-95 transition disabled:opacity-40"
              >
                <SwitchCamera size={24} />
              </button>
            </div>
            <p className="mt-3 text-center text-xs text-white/75">
              {grabando ? 'Soltá para terminar' : hint}
            </p>
          </>
        ) : null}
      </div>

      <input ref={galeriaRef} type="file" accept={accept} className="hidden" onChange={(e) => void alElegir(e)} />
      <input
        ref={nativaRef}
        type="file"
        accept={accept}
        capture={facing}
        className="hidden"
        onChange={(e) => void alElegir(e)}
      />
    </div>,
    document.body,
  );
}
