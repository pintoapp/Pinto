'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Camera, CameraOff, Gift, Keyboard } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQueryClient } from '@tanstack/react-query';
import { decodeReservationQR } from '@/lib/qr';
import { exito, error as hapticError, aviso } from '@/lib/haptics';

/**
 * Validación de reservas en el mostrador.
 *
 * Esta pantalla no existía: la app le mostraba al cliente un "QR" (que además
 * era un dibujo falso, ver src/lib/qr.ts) y le decía "el negocio lo va a
 * escanear", pero no había ningún lector en ningún lado. Y como nada en la
 * app escribía en loyalty_stamps, "Mis tarjetas" del usuario estaba siempre
 * vacía por más que visitara el local.
 *
 * El lector usa BarcodeDetector cuando existe (Chrome de Android). En iOS
 * Safari y en Firefox no existe: ahí se decodifica el cuadro con jsQR
 * sobre un <canvas> (se carga solo si hace falta). Y si no hay cámara o
 * permiso, queda la carga manual del código de 8 caracteres.
 */

interface CheckinResult {
  ok: boolean;
  error?: string;
  user_name?: string;
  party_size?: number;
  reservation_id?: string;
  stamps?: { stamp_id: string; current: number; required: number; reward: string; ready: boolean } | null;
  /** Lo devuelve campaign_offer() dentro de redeem_reservation (migración 014). */
  offer?: {
    ok: boolean;
    reasons: string[];
    tier: { label: string; min_people: number } | null;
    next_tier: { label: string; people_missing: number } | null;
  } | null;
}

// BarcodeDetector todavía no está en los tipos del DOM
declare global {
  interface Window {
    BarcodeDetector?: {
      new (options?: { formats?: string[] }): {
        detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
      };
      getSupportedFormats?: () => Promise<string[]>;
    };
  }
}

export default function CheckinPage() {
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  // Mientras se pide permiso de cámara (puede tardar lo que el usuario
  // tarde en tocar "Permitir"), un segundo toque abría OTRO stream y el
  // primero quedaba con la luz de la cámara prendida para siempre.
  const startingRef = useRef(false);
  const mountedRef = useRef(true);
  // Un QR rechazado se volvía a mandar cada 1,5 s mientras siguiera
  // enfrente de la cámara: el mostrador veía el mismo error en loop y la
  // base recibía un RPC por vez. Se recuerda el último código leído.
  const lastCodeRef = useRef<{ code: string; at: number } | null>(null);

  const [scanning, setScanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [result, setResult] = useState<CheckinResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lastStampId, setLastStampId] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);
  // Lo que define el descuento es el grupo que se PRESENTÓ, no el que
  // reservó. El mostrador tiene que poder corregirlo.
  const [partySize, setPartySize] = useState('');
  // El loop de la cámara captura submitCode una sola vez; si partySize
  // viviera solo en la clausura, escanear después de tipear la cantidad
  // mandaría el valor viejo y el descuento saldría mal. El ref siempre
  // tiene el último.
  const partySizeRef = useRef('');

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (mountedRef.current) setScanning(false);
  }, []);

  const submitCode = useCallback(async (rawCode: string, fromCamera = false) => {
    const code = decodeReservationQR(rawCode);
    if (fromCamera) {
      // El mismo QR dentro de los 6 s siguientes se ignora: ya se mostró
      // el resultado. Si el negocio quiere reintentar, lo aleja y lo vuelve
      // a acercar (o usa el código manual).
      const key = code ?? rawCode;
      const last = lastCodeRef.current;
      if (last && last.code === key && Date.now() - last.at < 6000) return;
      lastCodeRef.current = { code: key, at: Date.now() };
    }
    if (!code) {
      setResult({ ok: false, error: 'El código no tiene el formato de Pintó' });
      if (fromCamera) void aviso();
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setSubmitting(true);
    try {
      const { data, error } = await supabase.rpc('redeem_reservation', {
        p_code: code,
        p_party_size: partySizeRef.current ? parseInt(partySizeRef.current) : null,
      });
      if (error) throw error;
      const res = data as CheckinResult;
      if (!mountedRef.current) return;
      setResult(res);
      setLastStampId(res.stamps?.stamp_id ?? null);
      if (res.ok) {
        void exito();
        stopCamera();
        queryClient.invalidateQueries({ queryKey: ['pending_reservations'] });
        queryClient.invalidateQueries({ queryKey: ['business_stats'] });
        queryClient.invalidateQueries({ queryKey: ['business_reservations'] });
      } else {
        void hapticError();
      }
    } catch (err: any) {
      void hapticError();
      if (mountedRef.current) setResult({ ok: false, error: err?.message ?? 'No se pudo validar la reserva' });
    } finally {
      if (mountedRef.current) setSubmitting(false);
      busyRef.current = false;
    }
  }, [queryClient, stopCamera]);

  const startCamera = useCallback(async () => {
    if (startingRef.current || streamRef.current) return;
    setCameraError('');
    setResult(null);
    lastCodeRef.current = null;

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('No hay acceso a la cámara. Usá el código manual.');
      return;
    }

    startingRef.current = true;
    setStarting(true);
    try {
      // Detector: el nativo si está; si no, jsQR (import dinámico para no
      // sumarlo al bundle de quien tiene BarcodeDetector).
      let detect: (video: HTMLVideoElement) => Promise<string | null>;
      if (typeof window !== 'undefined' && window.BarcodeDetector) {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        detect = async (video) => {
          const codes = await detector.detect(video);
          return codes[0]?.rawValue ?? null;
        };
      } else {
        const jsQR = (await import('jsqr')).default;
        detect = async (video) => {
          const w = video.videoWidth, h = video.videoHeight;
          if (!w || !h) return null;
          // Se reduce el cuadro: jsQR en un 1080p tarda demasiado en un
          // teléfono modesto, y para un QR en pantalla sobra con 480 px.
          const scale = Math.min(1, 480 / Math.max(w, h));
          const cw = Math.round(w * scale), ch = Math.round(h * scale);
          const canvas = canvasRef.current ?? (canvasRef.current = document.createElement('canvas'));
          if (canvas.width !== cw) canvas.width = cw;
          if (canvas.height !== ch) canvas.height = ch;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return null;
          ctx.drawImage(video, 0, 0, cw, ch);
          const img = ctx.getImageData(0, 0, cw, ch);
          return jsQR(img.data, cw, ch, { inversionAttempts: 'dontInvert' })?.data ?? null;
        };
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      // Si mientras se esperaba el permiso la pantalla se cerró, el stream
      // que llega tarde se apaga acá: si no, la cámara quedaba encendida.
      if (!mountedRef.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (!mountedRef.current || streamRef.current !== stream) return;
      setScanning(true);

      // ~8 cuadros por segundo. Con requestAnimationFrame se analizaban 60
      // por segundo: batería y temperatura sin ganar nada en la lectura.
      const FRAME_MS = 125;
      const tick = async () => {
        const video = videoRef.current;
        if (!video || streamRef.current !== stream) return;
        if (!busyRef.current && video.readyState >= 2) {
          try {
            const raw = await detect(video);
            if (raw && streamRef.current === stream) await submitCode(raw, true);
          } catch { /* frame no legible, se sigue */ }
        }
        if (streamRef.current === stream) {
          scanTimerRef.current = setTimeout(() => { void tick(); }, FRAME_MS);
        }
      };
      scanTimerRef.current = setTimeout(() => { void tick(); }, FRAME_MS);
    } catch (err: any) {
      if (mountedRef.current) {
        setCameraError(
          err?.name === 'NotAllowedError'
            ? 'No diste permiso de cámara. Podés cargar el código a mano.'
            : 'No se pudo abrir la cámara. Cargá el código a mano.',
        );
      }
      stopCamera();
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  }, [submitCode, stopCamera]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  // La pestaña en segundo plano no necesita la cámara prendida.
  useEffect(() => {
    const onHide = () => { if (document.hidden) stopCamera(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [stopCamera]);

  const redeemReward = async () => {
    if (!lastStampId || redeeming) return;
    setRedeeming(true);
    try {
      const { data, error } = await supabase.rpc('redeem_loyalty_card', { p_stamp_id: lastStampId });
      if (error) { setResult({ ok: false, error: error.message }); return; }
      const res = data as { ok: boolean; error?: string; reward?: string };
      setResult(res.ok
        ? { ok: true, user_name: result?.user_name, stamps: null }
        : { ok: false, error: res.error });
      if (res.ok) void exito();
      setLastStampId(null);
    } finally {
      setRedeeming(false);
    }
  };

  if (!user) {
    return (
      <div className="max-w-lg mx-auto pt-20 text-center px-6">
        <p className="text-muted">Iniciá sesión con tu cuenta de negocio</p>
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto pb-24">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => { stopCamera(); router.back(); }} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint">
          <ArrowLeft size={20} />
        </button>
        <div>
          <h1 className="text-lg font-display font-bold">Validar reserva</h1>
          <p className="text-xs text-muted">Escaneá el QR del cliente o cargá su código</p>
        </div>
      </header>

      <div className="px-4 space-y-4">
        {/* Resultado */}
        {result && (
          <div className={`rounded-2xl p-4 border ${result.ok ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
            {result.ok ? (
              <>
                <p className="text-sm font-bold text-green-800">✅ Reserva validada</p>
                <p className="text-sm text-green-700 mt-0.5">
                  {result.user_name}
                  {result.party_size ? ` · ${result.party_size} ${result.party_size === 1 ? 'persona' : 'personas'}` : ''}
                </p>

                {/* El beneficio que corresponde a este grupo, a esta hora */}
                {result.offer?.ok && result.offer.tier && (
                  <div className="mt-3 bg-surface rounded-xl p-3 border border-green-100 text-center">
                    <p className="text-[0.65rem] text-faint uppercase tracking-wide">Aplicar</p>
                    <p className="text-2xl font-black text-brand-600 mt-0.5">{result.offer.tier.label}</p>
                  </div>
                )}
                {result.offer && !result.offer.ok && (
                  <div className="mt-3 bg-yellow-50 rounded-xl p-3 border border-yellow-200">
                    <p className="text-xs font-medium text-yellow-800">Sin descuento</p>
                    <ul className="text-[0.7rem] text-yellow-700 mt-1 space-y-0.5">
                      {result.offer.reasons?.map((r, i) => <li key={i}>• {r}</li>)}
                      {result.offer.next_tier && (
                        <li>• Faltan {result.offer.next_tier.people_missing} para {result.offer.next_tier.label}</li>
                      )}
                    </ul>
                  </div>
                )}
                {result.stamps && (
                  <div className="mt-3 bg-surface rounded-xl p-3 border border-green-100">
                    <p className="text-xs font-medium text-ink-soft">
                      🎯 Sellos: {result.stamps.current}/{result.stamps.required}
                    </p>
                    <div className="w-full bg-subtle rounded-full h-1.5 mt-2">
                      <div
                        className="bg-brand-500 h-1.5 rounded-full transition-all"
                        style={{ width: `${Math.min(100, (result.stamps.current / result.stamps.required) * 100)}%` }}
                      />
                    </div>
                    {result.stamps.ready && (
                      <button onClick={redeemReward} disabled={!lastStampId || redeeming}
                        className="mt-3 w-full min-h-[44px] flex items-center justify-center gap-2 py-2 bg-yellow-400 text-yellow-900 rounded-xl text-xs font-bold disabled:opacity-50">
                        <Gift size={14} /> Canjear: {result.stamps.reward}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm font-medium text-red-700 break-words">⚠️ {result.error}</p>
            )}
          </div>
        )}

        {/* Cámara */}
        <div className="bg-black rounded-2xl overflow-hidden aspect-square relative">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${scanning ? '' : 'opacity-0'}`}
          />
          {!scanning && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-white/70 gap-3 px-6 text-center">
              <CameraOff size={36} />
              <p className="text-xs">{cameraError || (starting ? 'Abriendo la cámara…' : 'La cámara está apagada')}</p>
            </div>
          )}
          {scanning && (
            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
              <div className="w-48 h-48 border-2 border-white/80 rounded-2xl" />
            </div>
          )}
        </div>

        <button
          onClick={() => (scanning ? stopCamera() : void startCamera())}
          disabled={starting}
          className="w-full min-h-[48px] flex items-center justify-center gap-2 py-3 bg-accent-500 text-white font-semibold rounded-xl active:scale-[0.98] transition disabled:opacity-60"
        >
          <Camera size={18} /> {scanning ? 'Detener cámara' : starting ? 'Abriendo…' : 'Escanear QR'}
        </button>

        {/* Carga manual */}
        <div className="bg-surface rounded-2xl border border-line shadow-sm p-4">
          <div className="flex items-center gap-2 mb-2">
            <Keyboard size={16} className="text-faint" />
            <p className="text-sm font-semibold">Código manual</p>
          </div>
          <p className="text-xs text-faint mb-3">
            Si la cámara no anda, pedile al cliente los 8 caracteres que figuran debajo de su QR.
          </p>
          <div className="flex items-center gap-2 mb-2">
            <label className="text-xs text-muted shrink-0">¿Cuántos vinieron?</label>
            <input
              type="number" min={1} max={50} inputMode="numeric"
              value={partySize}
              onChange={e => { setPartySize(e.target.value); partySizeRef.current = e.target.value; }}
              placeholder="auto"
              aria-label="Cantidad de personas que vinieron"
              className="w-20 px-2.5 py-2 rounded-lg border border-line-strong text-sm text-center outline-none focus:border-accent-400"
            />
            <span className="text-[0.65rem] text-faint">vacío = lo reservado</span>
          </div>
          <div className="flex gap-2">
            <input
              value={manualCode}
              onChange={e => setManualCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
              placeholder="AB2C3D4E"
              aria-label="Código de la reserva"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              className="flex-1 px-4 py-2.5 rounded-xl border border-line-strong text-sm font-mono tracking-widest text-center outline-none focus:border-accent-400"
            />
            <button
              onClick={() => { void submitCode(manualCode); setManualCode(''); }}
              disabled={manualCode.length !== 8 || submitting}
              className="min-h-[44px] px-5 py-2.5 bg-ink text-surface rounded-xl text-sm font-semibold disabled:opacity-40"
            >
              {submitting ? '...' : 'Validar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
