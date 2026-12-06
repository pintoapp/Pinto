'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Camera, CameraOff, Gift, Keyboard, Star } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQueryClient } from '@tanstack/react-query';
import { useMyBusiness } from '@/lib/business';
import { classifyScannedCode, perkDe, redeemPlusPerk, type BusinessPlusCols, type PlusRedeemResult } from '@/lib/negocioPlus';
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
 *
 * Desde 030 también lee la tarjeta Pintó Plus ("PLUS:XXXXXXXX", o sus 8
 * caracteres a mano) y aplica el beneficio Plus del local. Y si la reserva
 * que se valida es de un cliente Plus, ofrece aplicarle el beneficio ahí
 * mismo.
 */

interface Stamps {
  stamp_id: string;
  current: number;
  required: number;
  reward: string;
  /** 2 cuando el cliente es Plus: sellos dobles (030). */
  added?: number;
  ready: boolean;
}

interface CheckinResult {
  ok: boolean;
  error?: string;
  user_name?: string;
  party_size?: number;
  reservation_id?: string;
  stamps?: Stamps | null;
  /** Lo devuelve campaign_offer() dentro de redeem_reservation (migración 014). */
  offer?: {
    ok: boolean;
    reasons: string[];
    tier: { label: string; min_people: number } | null;
    next_tier: { label: string; people_missing: number } | null;
  } | null;
  /**
   * 030: null si el cliente no es Plus; { perk: null } si es Plus pero el
   * negocio no cargó beneficio; si no, el beneficio y si ya lo usó hoy.
   */
  plus?: { perk: string | null; value?: number | string; used_today?: boolean } | null;
}

/** El beneficio Plus que se aplicó (o no) desde una reserva validada. */
interface PlusApply {
  busy: boolean;
  result: PlusRedeemResult | null;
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
  const { business } = useMyBusiness();
  const tienePerk = !!perkDe(business as (typeof business & BusinessPlusCols) | null);
  // El loop de la cámara captura submitCode una vez: el dato va en un ref.
  const tienePerkRef = useRef(tienePerk);
  tienePerkRef.current = tienePerk;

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
  // Tarjeta Plus leída (en vez de una reserva). Se muestra una u otra.
  const [plusCard, setPlusCard] = useState<PlusRedeemResult | null>(null);
  const [plusApply, setPlusApply] = useState<PlusApply>({ busy: false, result: null });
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

  const onSuccess = useCallback(() => {
    void exito();
    stopCamera();
    queryClient.invalidateQueries({ queryKey: ['pending_reservations'] });
    queryClient.invalidateQueries({ queryKey: ['business_stats'] });
    queryClient.invalidateQueries({ queryKey: ['business_reservations'] });
    queryClient.invalidateQueries({ queryKey: ['business_plus_report'] });
  }, [queryClient, stopCamera]);

  /** Tarjeta Plus: aplica el beneficio. `fallback` = el código podía ser de una reserva. */
  const submitPlusCard = useCallback(async (code: string, fallback: boolean) => {
    const res = await redeemPlusPerk({ p_code: code });
    if (!mountedRef.current) return;
    if (!res.ok && fallback) {
      // Se probó primero como reserva y no existía: el mensaje tiene que
      // hablar de las dos cosas, no solo de la tarjeta.
      if (res.error === 'Esa tarjeta Plus no existe') {
        res.error = 'Código inválido: no es una reserva ni una tarjeta Plus';
      } else if (!tienePerkRef.current) {
        res.error = 'No encontramos una reserva con ese código. Si es una tarjeta Plus, primero cargá tu beneficio Plus en Ajustes.';
      }
    }
    if (res.ok) {
      setResult(null);
      setPlusCard(res);
      setLastStampId(res.stamps?.stamp_id ?? null);
      onSuccess();
    } else {
      setPlusCard(null);
      setResult({ ok: false, error: res.error ?? 'No se pudo aplicar el beneficio Plus' });
      void hapticError();
    }
  }, [onSuccess]);

  const submitCode = useCallback(async (rawCode: string, fromCamera = false) => {
    const scanned = classifyScannedCode(rawCode);
    if (fromCamera) {
      // El mismo QR dentro de los 6 s siguientes se ignora: ya se mostró
      // el resultado. Si el negocio quiere reintentar, lo aleja y lo vuelve
      // a acercar (o usa el código manual).
      const key = scanned.kind === 'invalid' ? rawCode : scanned.code;
      const last = lastCodeRef.current;
      if (last && last.code === key && Date.now() - last.at < 6000) return;
      lastCodeRef.current = { code: key, at: Date.now() };
    }
    if (scanned.kind === 'invalid') {
      setPlusCard(null);
      setResult({ ok: false, error: 'El código no tiene el formato de Pintó' });
      if (fromCamera) void aviso();
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setSubmitting(true);
    setPlusApply({ busy: false, result: null });
    try {
      if (scanned.kind === 'plus') {
        await submitPlusCard(scanned.code, false);
        return;
      }
      const { data, error } = await supabase.rpc('redeem_reservation', {
        p_code: scanned.code,
        p_party_size: partySizeRef.current ? parseInt(partySizeRef.current) : null,
      });
      if (error) throw error;
      const res = data as CheckinResult;
      if (!mountedRef.current) return;
      // 8 caracteres sin prefijo que no son de ninguna reserva: puede ser
      // una tarjeta Plus tipeada a mano.
      if (!res.ok && res.error === 'Código inválido' && scanned.kind === 'ambiguous') {
        await submitPlusCard(scanned.code, true);
        return;
      }
      setPlusCard(null);
      setResult(res);
      setLastStampId(res.stamps?.stamp_id ?? null);
      if (res.ok) {
        onSuccess();
      } else {
        void hapticError();
      }
    } catch (err: any) {
      void hapticError();
      if (mountedRef.current) {
        setPlusCard(null);
        setResult({ ok: false, error: err?.message ?? 'No se pudo validar la reserva' });
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
      busyRef.current = false;
    }
  }, [onSuccess, submitPlusCard]);

  /** "Aplicar beneficio Plus" después de validar la reserva de un cliente Plus. */
  const applyPlusFromReservation = async () => {
    const rid = result?.reservation_id;
    if (!rid || plusApply.busy) return;
    setPlusApply({ busy: true, result: null });
    const res = await redeemPlusPerk({ p_reservation_id: rid });
    if (!mountedRef.current) return;
    setPlusApply({ busy: false, result: res });
    if (res.ok) {
      void exito();
      queryClient.invalidateQueries({ queryKey: ['business_plus_report'] });
    } else {
      void hapticError();
    }
  };

  const startCamera = useCallback(async () => {
    if (startingRef.current || streamRef.current) return;
    setCameraError('');
    setResult(null);
    setPlusCard(null);
    setPlusApply({ busy: false, result: null });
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
      if (plusCard) {
        // Se canjeó desde la tarjeta Plus: queda la tarjeta, sin sellos.
        if (res.ok) setPlusCard({ ...plusCard, stamps: null });
        else { setPlusCard(null); setResult({ ok: false, error: res.error }); }
      } else {
        setResult(res.ok
          ? { ok: true, user_name: result?.user_name, stamps: null, reservation_id: result?.reservation_id, plus: result?.plus }
          : { ok: false, error: res.error });
      }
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
          <p className="text-xs text-muted">Escaneá el QR de la reserva o de la tarjeta Plus</p>
        </div>
      </header>

      <div className="px-4 space-y-4">
        {/* Tarjeta Plus aplicada */}
        {plusCard?.ok && (
          <div className="rounded-2xl p-4 border-2 border-amber-400 bg-amber-50 dark:bg-amber-500/15 dark:border-amber-500/60">
            <div className="flex items-center gap-3">
              {plusCard.avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={plusCard.avatar_url} alt="" className="w-12 h-12 rounded-full object-cover ring-2 ring-amber-400 shrink-0" />
              ) : (
                <span className="w-12 h-12 rounded-full bg-amber-400 text-amber-950 flex items-center justify-center shrink-0" aria-hidden>
                  <Star size={22} fill="currentColor" />
                </span>
              )}
              <div className="min-w-0">
                <p className="text-sm font-bold text-amber-900 dark:text-amber-100 break-words">⭐ Cliente Plus · {plusCard.user_name}</p>
                <p className="text-xs text-amber-800 dark:text-amber-200">Beneficio Plus aplicado. Uno por día.</p>
              </div>
            </div>
            <div className="mt-3 bg-surface rounded-xl p-3 border border-amber-200 dark:border-amber-500/30 text-center">
              <p className="text-[0.65rem] text-faint uppercase tracking-wide">Corresponde</p>
              <p className="text-xl font-black text-amber-600 dark:text-amber-400 mt-0.5 break-words">{plusCard.perk}</p>
            </div>
            {plusCard.stamps && (
              <StampsBox stamps={plusCard.stamps} onRedeem={redeemReward} disabled={!lastStampId || redeeming} />
            )}
          </div>
        )}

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
                  <StampsBox stamps={result.stamps} onRedeem={redeemReward} disabled={!lastStampId || redeeming} />
                )}

                {/* 030: el cliente es Plus */}
                {result.plus && result.plus.perk && (
                  <PlusReservationBox
                    userName={result.user_name ?? 'El cliente'}
                    perk={result.plus.perk}
                    usedToday={!!result.plus.used_today}
                    apply={plusApply}
                    onApply={() => { void applyPlusFromReservation(); }}
                  />
                )}
                {result.plus && !result.plus.perk && (
                  <div className="mt-3 rounded-xl p-3 border border-amber-200 bg-amber-50 dark:bg-amber-500/15 dark:border-amber-500/30">
                    <p className="text-xs text-amber-900 dark:text-amber-100">
                      ⭐ Es cliente Plus. <Link href="/negocio/ajustes/#beneficio-plus" className="underline font-semibold">Cargá un beneficio Plus en Ajustes</Link> para atraer más clientes como este.
                    </p>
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
            Si la cámara no anda, pedile al cliente los 8 caracteres que figuran debajo de su QR (de la reserva o de su tarjeta Plus).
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
              aria-label="Código de la reserva o de la tarjeta Plus"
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

function StampsBox({ stamps, onRedeem, disabled }: { stamps: Stamps; onRedeem: () => void; disabled: boolean }) {
  const dobles = (stamps.added ?? 1) > 1;
  return (
    <div className="mt-3 bg-surface rounded-xl p-3 border border-green-100 dark:border-line">
      <p className="text-xs font-medium text-ink-soft">
        🎯 Sellos: {stamps.current}/{stamps.required}
        {dobles && <span className="ml-1.5 font-bold text-amber-600 dark:text-amber-400">· sellos dobles por Plus ⭐</span>}
      </p>
      <div className="w-full bg-subtle rounded-full h-1.5 mt-2">
        <div
          className="bg-brand-500 h-1.5 rounded-full transition-all"
          style={{ width: `${Math.min(100, (stamps.current / stamps.required) * 100)}%` }}
        />
      </div>
      {stamps.ready && (
        <button onClick={onRedeem} disabled={disabled}
          className="mt-3 w-full min-h-[44px] flex items-center justify-center gap-2 py-2 bg-yellow-400 text-yellow-900 rounded-xl text-xs font-bold disabled:opacity-50">
          <Gift size={14} /> Canjear: {stamps.reward}
        </button>
      )}
    </div>
  );
}

function PlusReservationBox({
  userName, perk, usedToday, apply, onApply,
}: { userName: string; perk: string; usedToday: boolean; apply: PlusApply; onApply: () => void }) {
  const res = apply.result;
  // "Ya usó su beneficio Plus hoy" (o lo usó antes de esta reserva): no se
  // puede volver a aplicar, el botón queda apagado.
  const yaUsado = usedToday || (!!res && !res.ok && /ya usó/i.test(res.error ?? ''));
  return (
    <div className="mt-3 rounded-xl p-3 border-2 border-amber-400 bg-amber-50 dark:bg-amber-500/15 dark:border-amber-500/60">
      <p className="text-sm font-bold text-amber-900 dark:text-amber-100 break-words">
        ⭐ {userName} es Plus: le corresponde {perk}
      </p>
      {res?.ok ? (
        <p className="mt-2 text-xs font-semibold text-green-700 dark:text-green-300">✅ Beneficio Plus aplicado</p>
      ) : (
        <>
          {usedToday && !res && (
            <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">Ya usó su beneficio Plus hoy en tu local.</p>
          )}
          {res && !res.ok && (
            <p className="mt-1 text-xs font-medium text-red-700 dark:text-red-300 break-words">⚠️ {res.error}</p>
          )}
          <button
            type="button"
            onClick={onApply}
            disabled={apply.busy || yaUsado}
            className="mt-2 w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-amber-400 text-amber-950 text-sm font-bold disabled:opacity-50 active:scale-[0.98] transition"
          >
            <Star size={16} fill="currentColor" /> {apply.busy ? 'Aplicando…' : 'Aplicar beneficio Plus'}
          </button>
        </>
      )}
    </div>
  );
}
