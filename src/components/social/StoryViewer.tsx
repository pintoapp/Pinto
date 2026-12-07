'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { X, ShoppingBag, Tag, Send, Pause, Loader2, Volume2, VolumeX } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { tap } from '@/lib/haptics';
import { useRubroDeNegocio } from '@/lib/rubro';
import { VerifiedBadge } from './VerifiedBadge';
import { LogoNegocio, haceCuanto } from './PostCard';
import { esVideo } from '@/components/media/media';
import type { MediaType } from '@/types/database';

export type Story = {
  id: string;
  media_url: string;
  /** 031. stories_bar() (025) todavía no lo devuelve: se decide por la extensión. */
  media_type?: MediaType | null;
  caption: string | null;
  created_at: string;
  product_id: string | null;
  campaign_id: string | null;
  seen: boolean;
};

/** Una fila de stories_bar() (025): un negocio con sus historias vigentes. */
export type StoryGroup = {
  business_id: string;
  name: string;
  logo_url: string | null;
  is_verified: boolean;
  stories: Story[];
  all_seen: boolean;
  following: boolean;
  latest_at: string;
};

const DURACION_MS = 5000;
/** Para la barra de un video cuya duración no se conoce (WebM de Chrome). */
const VIDEO_MAX_MS = 15000;
const UMBRAL_CIERRE = 110;   // px hacia abajo para cerrar
const TOQUE_MS = 250;        // más que esto es "mantener", no "tocar"

/** Se arranca por la primera historia que no viste, como en Instagram. */
function primeraNoVista(g: StoryGroup | undefined): number {
  if (!g) return 0;
  const i = g.stories.findIndex(s => !s.seen);
  return i < 0 ? 0 : i;
}

/**
 * Visor de historias a pantalla completa.
 *
 * El avance va con requestAnimationFrame y no con una animación CSS: con
 * "reducir movimiento" activado, globals.css deja todas las animaciones en
 * 0.01 ms, y una barra de progreso en CSS habría salteado todas las
 * historias de golpe. Con JS el tiempo es tiempo real para todos.
 *
 * Gestos: tocar a la izquierda = anterior, a la derecha = siguiente,
 * mantener = pausa, deslizar hacia abajo = cerrar. Teclado: flechas, espacio
 * y Escape.
 *
 * Videos (031): la historia termina cuando termina el video, no a los 5 s;
 * la barra sigue al currentTime. Suenan, con un botón de silencio. Hay UN
 * solo <video> para todas las historias: iOS habilita el sonido por
 * elemento después de un toque, y con un elemento nuevo por historia cada
 * video siguiente volvía a quedar bloqueado. Si el navegador no deja
 * reproducir con sonido, arranca mudo y el botón lo destraba.
 */
export function StoryViewer({
  grupos,
  inicio,
  onClose,
  onSeen,
}: {
  grupos: StoryGroup[];
  inicio: number;
  onClose: () => void;
  onSeen?: (storyId: string, businessId: string) => void;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const [gi, setGi] = useState(inicio);
  const [si, setSi] = useState(() => primeraNoVista(grupos[inicio]));
  const [cargadaId, setCargadaId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);
  const [pausa, setPausa] = useState(false);
  const [dy, setDy] = useState(0);
  const [silencio, setSilencio] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const barraRef = useRef<HTMLDivElement>(null);
  const transcurrido = useRef(0);
  const vistas = useRef(new Set<string>());
  const toque = useRef<{ x: number; y: number; t: number } | null>(null);

  const grupo = grupos[gi];
  const story = grupo?.stories[si];
  const cargada = !!story && (cargadaId === story.id || errorId === story.id);
  const esVid = !!story && esVideo(story.media_type, story.media_url);
  // stories_bar() no trae la categoría: se pide aparte, en lote y con caché.
  const rubro = useRubroDeNegocio(story?.product_id ? grupo?.business_id : null);
  const IconoItem = rubro?.Icono ?? ShoppingBag;

  const siguiente = useCallback(() => {
    if (!grupo) return;
    if (si < grupo.stories.length - 1) setSi(si + 1);
    else if (gi < grupos.length - 1) { setGi(gi + 1); setSi(primeraNoVista(grupos[gi + 1])); }
    else onClose();
  }, [grupo, si, gi, grupos, onClose]);

  const anterior = useCallback(() => {
    if (si > 0) setSi(si - 1);
    else if (gi > 0) { setGi(gi - 1); setSi(grupos[gi - 1].stories.length - 1); }
    else {
      // Primera de todas: se reinicia en vez de no hacer nada.
      transcurrido.current = 0;
      if (barraRef.current) barraRef.current.style.transform = 'scaleX(0)';
      if (videoRef.current) videoRef.current.currentTime = 0;
    }
  }, [si, gi, grupos]);

  // El bucle de animación lee la función por ref para no reiniciarse (y
  // perder el progreso) cada vez que cambia su identidad.
  const siguienteRef = useRef(siguiente);
  siguienteRef.current = siguiente;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Historia nueva: progreso a cero.
  useEffect(() => {
    transcurrido.current = 0;
    if (barraRef.current) barraRef.current.style.transform = 'scaleX(0)';
  }, [story?.id]);

  // Avance automático. Corre solo con la imagen cargada (si no, una foto
  // lenta se "consumía" entera mostrando la ruedita) y sin pausa ni arrastre.
  useEffect(() => {
    if (!story || !cargada || pausa || dy) return;
    // Video que no cargó: avanza con el tiempo fijo, como una foto rota.
    const video = esVid && errorId !== story.id ? videoRef.current : null;
    let raf = 0;
    let ultimo = performance.now();
    const paso = (t: number) => {
      // Tope por cuadro: al volver de otra pestaña rAF entrega un salto de
      // minutos y la historia terminaba sin que nadie la viera.
      transcurrido.current += Math.min(100, t - ultimo);
      ultimo = t;
      if (video) {
        // El video avanza solo con su evento `ended`; acá solo la barra.
        const d = video.duration;
        const p = Number.isFinite(d) && d > 0 ? video.currentTime / d : transcurrido.current / VIDEO_MAX_MS;
        if (barraRef.current) barraRef.current.style.transform = `scaleX(${Math.min(1, p)})`;
        raf = requestAnimationFrame(paso);
        return;
      }
      const p = Math.min(1, transcurrido.current / DURACION_MS);
      if (barraRef.current) barraRef.current.style.transform = `scaleX(${p})`;
      if (p >= 1) { siguienteRef.current(); return; }
      raf = requestAnimationFrame(paso);
    };
    raf = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(raf);
  }, [story, cargada, pausa, dy, esVid, errorId]);

  // Reproducir / pausar el video con la misma pausa que las fotos (mantener
  // apretado, arrastrar, pestaña oculta). Con sonido salvo que el navegador
  // lo bloquee: entonces mudo, y el botón de sonido lo destraba.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !story) return;
    if (!esVid) { v.pause(); return; }
    // Sin esperar a `cargada`: iOS no baja datos de un video hasta que se le
    // pide play(), así que esperar el loadeddata dejaba la ruedita para siempre.
    if (pausa || dy) { v.pause(); return; }
    v.muted = silencio;
    v.play().catch((e: unknown) => {
      if ((e as { name?: string })?.name === 'NotAllowedError' && !v.muted) {
        v.muted = true;
        setSilencio(true);
        void v.play().catch(() => undefined);
      }
    });
  }, [story, esVid, pausa, dy, silencio]);

  // Marcar como vista: una vez por historia, solo con sesión. El duplicado
  // (23505) es esperable si la viste desde otro dispositivo.
  useEffect(() => {
    if (!story || !cargada || !grupo || story.seen || vistas.current.has(story.id)) return;
    vistas.current.add(story.id);
    if (!user) return;
    void supabase.from('story_views').insert({ post_id: story.id, user_id: user.id })
      .then(({ error }) => {
        if (error && error.code !== '23505') return;
        onSeen?.(story.id, grupo.business_id);
      });
  }, [story, cargada, grupo, user, onSeen]);

  // Precarga de la siguiente: el salto entre historias tiene que ser
  // instantáneo, no una ruedita cada 5 segundos.
  useEffect(() => {
    if (!grupo) return;
    const prox = grupo.stories[si + 1] ?? grupos[gi + 1]?.stories[primeraNoVista(grupos[gi + 1])];
    // Los videos no se precargan: serían MB bajados para algo que capaz no se mira.
    if (prox && !esVideo(prox.media_type, prox.media_url)) { const img = new Image(); img.decoding = 'async'; img.src = prox.media_url; }
  }, [grupo, grupos, gi, si]);

  // Teclado, pausa al ocultar la pestaña y scroll del fondo bloqueado.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      else if (e.key === 'ArrowRight') siguienteRef.current();
      else if (e.key === 'ArrowLeft') anteriorRef.current();
      else if (e.key === ' ') { e.preventDefault(); setPausa(p => !p); }
    };
    const onVis = () => setPausa(document.hidden);
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVis);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVis);
      document.body.style.overflow = prev;
    };
  }, []);
  const anteriorRef = useRef(anterior);
  anteriorRef.current = anterior;

  if (!grupo || !story) return null;

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    toque.current = { x: e.clientX, y: e.clientY, t: Date.now() };
    setPausa(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!toque.current) return;
    const d = e.clientY - toque.current.y;
    setDy(d > 0 ? d : 0);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const t = toque.current;
    toque.current = null;
    setPausa(false);
    if (!t) return;
    if (dy > UMBRAL_CIERRE) { onClose(); return; }
    setDy(0);
    const rapido = Date.now() - t.t < TOQUE_MS;
    const quieto = Math.abs(e.clientY - t.y) < 12 && Math.abs(e.clientX - t.x) < 12;
    if (rapido && quieto) {
      void tap();
      if (e.clientX < window.innerWidth / 3) anterior(); else siguiente();
    }
  };
  const onPointerCancel = () => { toque.current = null; setPausa(false); setDy(0); };

  const ir = (ruta: string) => { void tap(); onClose(); router.push(ruta); };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={`Historias de ${grupo.name}`}
      style={{ opacity: dy ? Math.max(0.4, 1 - dy / 500) : 1 }}
    >
      <div
        className="relative h-full max-w-lg mx-auto"
        style={{
          transform: dy ? `translateY(${dy}px) scale(${Math.max(0.9, 1 - dy / 2000)})` : undefined,
          transition: toque.current ? 'none' : 'transform .2s ease-out',
          paddingTop: 'var(--sat, 0px)',
          paddingBottom: 'var(--sab, 0px)',
        }}
      >
        {/* Capa de gestos con la imagen */}
        <div
          className="absolute inset-0 flex items-center justify-center touch-none select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onContextMenu={e => e.preventDefault()}
        >
          <video
            ref={videoRef}
            src={esVid ? story.media_url : undefined}
            playsInline
            preload="auto"
            aria-label={esVid ? (story.caption ?? `Historia de ${grupo.name}`) : undefined}
            aria-hidden={!esVid}
            onLoadedData={() => { if (esVid) setCargadaId(story.id); }}
            onPlaying={() => { if (esVid) setCargadaId(story.id); }}
            onError={() => { if (esVid) setErrorId(story.id); }}
            onEnded={() => { if (esVid) siguienteRef.current(); }}
            className={esVid ? 'max-h-full w-full object-contain' : 'hidden'}
          />
          {!esVid && (
            <img
              key={story.id}
              src={story.media_url}
              alt={story.caption ?? `Historia de ${grupo.name}`}
              draggable={false}
              decoding="async"
              onLoad={() => setCargadaId(story.id)}
              onError={() => setErrorId(story.id)}
              className="max-h-full w-full object-contain"
            />
          )}
          {!cargada && <Loader2 size={32} className="absolute animate-spin text-white/80" aria-label="Cargando" />}
          {errorId === story.id && (
            <p className="absolute text-white/80 text-sm">No se pudo cargar esta historia</p>
          )}
        </div>

        {/* Arriba: progreso y negocio. pointer-events solo en los botones. */}
        <div
          className="absolute inset-x-0 top-0 pt-2 px-2 bg-gradient-to-b from-black/60 to-transparent pointer-events-none"
          style={{ paddingTop: 'calc(0.5rem + var(--sat, 0px))' }}
        >
          <div className="flex gap-1" aria-hidden>
            {grupo.stories.map((s, i) => (
              <div key={s.id} className="h-[3px] flex-1 rounded-full bg-white/30 overflow-hidden">
                <div
                  ref={i === si ? barraRef : undefined}
                  className="h-full bg-white origin-left"
                  style={{ transform: i < si ? 'scaleX(1)' : 'scaleX(0)' }}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-2">
            <button
              onClick={() => ir(`/local?id=${grupo.business_id}`)}
              className="pointer-events-auto flex items-center gap-2 min-h-[44px] min-w-0 text-left"
            >
              <LogoNegocio url={grupo.logo_url} nombre={grupo.name} size={32} />
              <span className="text-white text-sm font-semibold truncate">{grupo.name}</span>
              {grupo.is_verified && <VerifiedBadge size={14} />}
              <span className="text-white/70 text-xs shrink-0">{haceCuanto(story.created_at)}</span>
            </button>
            {pausa && !dy && <Pause size={16} className="text-white/80 ml-1" aria-label="En pausa" />}
            {esVid && (
              <button
                onClick={() => {
                  // El toque del usuario es lo que iOS pide para sacar el mudo.
                  const nuevo = !silencio;
                  setSilencio(nuevo);
                  const v = videoRef.current;
                  if (v) { v.muted = nuevo; if (!pausa) void v.play().catch(() => undefined); }
                }}
                aria-label={silencio ? 'Activar sonido' : 'Silenciar'}
                aria-pressed={!silencio}
                className="pointer-events-auto ml-auto min-w-[44px] min-h-[44px] flex items-center justify-center text-white"
              >
                {silencio ? <VolumeX size={22} /> : <Volume2 size={22} />}
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Cerrar historias"
              autoFocus
              className={`pointer-events-auto ${esVid ? '' : 'ml-auto'} min-w-[44px] min-h-[44px] flex items-center justify-center text-white`}
            >
              <X size={26} />
            </button>
          </div>
        </div>

        {/* Abajo: texto y acciones */}
        <div
          className="absolute inset-x-0 bottom-0 px-4 pt-10 bg-gradient-to-t from-black/70 to-transparent pointer-events-none"
          style={{ paddingBottom: 'calc(1rem + var(--sab, 0px))' }}
        >
          {story.caption && (
            <p className="text-white text-sm leading-snug mb-3 whitespace-pre-line break-words drop-shadow">{story.caption}</p>
          )}
          <div className="flex items-center gap-2">
            <button
              onClick={() => ir(`/mensajes?id=${grupo.business_id}`)}
              className="pointer-events-auto flex-1 min-h-[48px] rounded-full border border-white/60 text-white/90 text-sm text-left px-4 flex items-center gap-2 active:bg-white/10"
            >
              <Send size={16} /> Responder…
            </button>
            {story.product_id ? (
              <button
                onClick={() => ir(`/local?id=${grupo.business_id}&producto=${story.product_id}`)}
                className="pointer-events-auto min-h-[48px] px-5 rounded-full bg-brand-500 text-white text-sm font-bold flex items-center gap-1.5 active:scale-95 transition"
              >
                <IconoItem size={16} /> {rubro?.verItem ?? 'Ver producto'}
              </button>
            ) : story.campaign_id ? (
              <button
                onClick={() => ir(`/campana?id=${story.campaign_id}`)}
                className="pointer-events-auto min-h-[48px] px-5 rounded-full bg-white text-black text-sm font-bold flex items-center gap-1.5 active:scale-95 transition"
              >
                <Tag size={16} /> Ver promo
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
