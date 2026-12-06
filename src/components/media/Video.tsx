'use client';

import { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';
import { tiempoRestante, urlMiniatura, venceVideo } from './media';

/**
 * La hora actual, que se refresca sola cada `cadaMs`: para las cuentas
 * regresivas de los videos de 24 h y para esconder los que vencen con la
 * pantalla abierta.
 */
export function useAhora(cadaMs = 60_000): number {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAhora(Date.now()), cadaMs);
    return () => clearInterval(t);
  }, [cadaMs]);
  return ahora;
}

/**
 * "⏳ 18 h": lo que le queda a un video antes de borrarse (034). Sin
 * `expiresAt` se calcula desde `createdAt` + 24 h; si no hay ninguno de los
 * dos, o ya venció, no muestra nada.
 */
export function ChipVence({
  expiresAt,
  createdAt,
  className = '',
}: {
  expiresAt?: string | null;
  createdAt?: string | null;
  className?: string;
}) {
  const ahora = useAhora();
  const vence = venceVideo(expiresAt, createdAt);
  const texto = vence == null ? '' : tiempoRestante(vence, ahora);
  if (!texto) return null;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[0.65rem] font-semibold leading-none text-white tabular-nums ${className}`}
      title={`Este video se borra en ${texto}`}
    >
      <span aria-hidden>⏳</span> {texto}
      <span className="sr-only"> para que se borre</span>
    </span>
  );
}

/**
 * Video de un feed: mudo, en bucle y SOLO reproduciéndose mientras se ve.
 *
 * Diez videos sonando a la vez en la portada se comen los datos y la
 * batería; con IntersectionObserver arranca cuando más de la mitad está en
 * pantalla y se pausa al salir. preload="metadata" para que la lista no
 * baje los MB de cada video antes de que nadie lo mire.
 *
 * El botón de sonido frena la propagación: en PostCard el toque sobre la
 * foto es el doble toque de "me gusta".
 */
export function VideoAuto({
  src,
  className = '',
  label,
  conSonido = true,
}: {
  src: string;
  className?: string;
  label?: string;
  conSonido?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(([e]) => {
      if (!e) return;
      if (e.isIntersecting && e.intersectionRatio >= 0.5 && !document.hidden) {
        void v.play().catch(() => undefined);
      } else {
        v.pause();
      }
    }, { threshold: [0, 0.5, 1] });
    obs.observe(v);
    const onVis = () => { if (document.hidden) v.pause(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      obs.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      v.pause();
    };
  }, [src]);

  return (
    <div className="relative">
      <video
        ref={ref}
        src={urlMiniatura(src)}
        muted={muted}
        loop
        playsInline
        preload="metadata"
        aria-label={label}
        className={className}
      />
      {conSonido && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const v = ref.current;
            setMuted(m => !m);
            // Sacar el mudo con el toque del usuario: iOS lo permite solo así.
            if (v) { v.muted = !muted; void v.play().catch(() => undefined); }
          }}
          aria-label={muted ? 'Activar sonido' : 'Silenciar'}
          aria-pressed={!muted}
          className="absolute bottom-2 right-2 w-11 h-11 flex items-center justify-center"
        >
          <span className="w-8 h-8 rounded-full bg-black/55 text-white flex items-center justify-center">
            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </span>
        </button>
      )}
    </div>
  );
}

/**
 * Miniatura de video para grillas: el primer cuadro y un ícono de play.
 * No se reproduce; tocarla abre el visor (lo decide el contenedor).
 */
export function VideoMiniatura({
  src,
  className = '',
  iconSize = 18,
  expiresAt,
  createdAt,
}: {
  src: string;
  className?: string;
  iconSize?: number;
  /** Para el chip "⏳ 18 h" (034). Sin ninguno de los dos no hay chip. */
  expiresAt?: string | null;
  createdAt?: string | null;
}) {
  return (
    <>
      <video
        src={urlMiniatura(src)}
        muted
        playsInline
        preload="metadata"
        tabIndex={-1}
        aria-hidden
        className={`pointer-events-none ${className}`}
      />
      <span className="absolute inset-0 flex items-center justify-center pointer-events-none" aria-hidden>
        <span className="rounded-full bg-black/50 p-2 text-white">
          <Play size={iconSize} className="fill-white" />
        </span>
      </span>
      {(expiresAt || createdAt) && (
        <ChipVence expiresAt={expiresAt} createdAt={createdAt} className="absolute top-1 left-1 pointer-events-none" />
      )}
    </>
  );
}
