'use client';

import { useRequiereApp } from '@/lib/vistaNavegador';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Heart, MessageCircle, ShoppingBag, Tag } from 'lucide-react';
import { useRubroDeNegocio } from '@/lib/rubro';
import { formatDistanceToNowStrict } from 'date-fns';
import { es } from 'date-fns/locale/es';
import { formatMoney } from '@/lib/money';
import { tap } from '@/lib/haptics';
import { VerifiedBadge } from './VerifiedBadge';
import { useFollow, useLike, type FeedPost } from './hooks';
import { ChipVence, VideoAuto, useAhora } from '@/components/media/Video';
import { esVideo, videoVencido } from '@/components/media/media';

/** "hace 3 horas". Sin fecha válida no se muestra nada antes que "NaN". */
export function haceCuanto(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return formatDistanceToNowStrict(d, { locale: es, addSuffix: true });
}

/** Logo redondo con la inicial de respaldo: muchos negocios no subieron logo. */
export function LogoNegocio({ url, nombre, size = 36 }: { url: string | null | undefined; nombre: string; size?: number }) {
  return url ? (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      width={size}
      height={size}
      className="rounded-full object-cover bg-subtle shrink-0"
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      className="rounded-full bg-gradient-to-br from-brand-100 to-accent-100 text-brand-700 font-bold flex items-center justify-center shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      aria-hidden
    >
      {nombre?.[0]?.toUpperCase() ?? '🏪'}
    </span>
  );
}

const CAPTION_CORTA = 110;

/**
 * Tarjeta de publicación de un negocio.
 *
 * Es lo que reemplaza al posteo de Instagram, con la diferencia que importa:
 * debajo de la foto se puede ver el producto ("Ver en la carta", "Ver servicio"…
 * según el rubro) o ir a la promo sin
 * salir de la app. Ese botón es el objetivo de la tarjeta (llevar gente al
 * local); el like es el gancho. En Pintó no se vende: se paga en el local.
 *
 * `onNavigate` lo usa la hoja del local para cerrarse antes de navegar.
 */
export function PostCard({
  post,
  variant = 'feed',
  onNavigate,
}: {
  post: FeedPost;
  variant?: 'feed' | 'sheet';
  onNavigate?: () => void;
}) {
  const { liked, count, toggle, like } = useLike(post);
  const requiereApp = useRequiereApp();
  const follow = useFollow(post.business_id, post.following);
  // posts_feed() no trae la categoría: se pide aparte, en lote y con caché.
  const rubro = useRubroDeNegocio(post.product_id ? post.business_id : null);
  const IconoItem = rubro?.Icono ?? ShoppingBag;
  const [expandida, setExpandida] = useState(false);
  const [corazon, setCorazon] = useState(0);
  const ultimoToque = useRef(0);
  const ahora = useAhora();

  // El corazón grande se apaga solo; el timeout se limpia si la tarjeta se
  // desmonta (scroll virtualizado, cambio de pantalla).
  useEffect(() => {
    if (!corazon) return;
    const t = setTimeout(() => setCorazon(0), 800);
    return () => clearTimeout(t);
  }, [corazon]);

  // Los videos vencen a las 24 h (034) y su archivo se borra: si venció con
  // la pantalla abierta (o el barrido de la base todavía no pasó), la
  // tarjeta desaparece en vez de mostrar un video roto.
  if (videoVencido(post, post.media_url, ahora)) return null;
  const video = esVideo(post.media_type, post.media_url);

  const onImagen = () => {
    const ahora = Date.now();
    if (ahora - ultimoToque.current < 300) {
      ultimoToque.current = 0;
      // En el navegador del celular (link compartido) dar me gusta pide
      // instalar la app, igual que el botón del corazón.
      if (requiereApp.pedir('dar me gusta')) return;
      setCorazon(c => c + 1);
      like();
    } else {
      ultimoToque.current = ahora;
    }
  };

  const caption = post.caption?.trim() ?? '';
  const larga = caption.length > CAPTION_CORTA;
  const linkLocal = `/local?id=${post.business_id}`;

  return (
    <article className={variant === 'feed' ? 'bg-surface border border-line rounded-2xl overflow-hidden shadow-sm' : ''}>
      <header className={`flex items-center gap-2.5 ${variant === 'feed' ? 'px-3 py-2.5' : 'pb-3'}`}>
        <Link href={linkLocal} onClick={onNavigate} className="flex items-center gap-2.5 min-w-0 flex-1 min-h-[44px]">
          <LogoNegocio url={post.logo_url} nombre={post.business_name} />
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <span className="font-semibold text-sm text-ink truncate">{post.business_name}</span>
              {post.is_verified && <VerifiedBadge size={14} />}
            </div>
            <p className="text-[0.7rem] text-faint">{haceCuanto(post.created_at)}</p>
          </div>
        </Link>
        {variant === 'feed' && !follow.siguiendo && (
          <button
            onClick={() => void follow.toggle()}
            className="shrink-0 min-h-[44px] px-3 text-sm font-semibold text-brand-500 active:scale-95 transition"
          >
            Seguir
          </button>
        )}
      </header>

      <div
        className={`relative bg-subtle select-none ${variant === 'sheet' ? 'rounded-2xl overflow-hidden' : ''}`}
        onClick={onImagen}
      >
        {video ? (
          <VideoAuto
            src={post.media_url}
            label={caption ? caption.slice(0, 120) : `Video de ${post.business_name}`}
            className="block w-full aspect-[4/5] object-cover"
          />
        ) : (
          <img
            src={post.media_url}
            alt={caption ? caption.slice(0, 120) : `Publicación de ${post.business_name}`}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="w-full aspect-[4/5] object-cover"
          />
        )}
        {video && (
          <ChipVence
            expiresAt={post.expires_at}
            createdAt={post.created_at}
            className="absolute top-2 left-2 pointer-events-none"
          />
        )}
        {corazon > 0 && (
          <span key={corazon} className="absolute inset-0 flex items-center justify-center pointer-events-none" aria-hidden>
            <Heart size={96} className="fill-white text-white drop-shadow-xl animate-pop" />
          </span>
        )}
      </div>

      <div className={variant === 'feed' ? 'px-3 pt-1 pb-3' : 'pt-2'}>
        <div className="flex items-center -ml-2.5">
          <button
            onClick={toggle}
            aria-pressed={liked}
            aria-label={liked ? 'Quitar me gusta' : 'Me gusta'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center active:scale-90 transition"
          >
            <Heart size={24} className={liked ? 'fill-red-500 text-red-500 animate-pop' : 'text-ink'} />
          </button>
          <Link
            href={`/mensajes?id=${post.business_id}`}
            onClick={() => { void tap(); onNavigate?.(); }}
            aria-label={`Escribirle a ${post.business_name}`}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-ink"
          >
            <MessageCircle size={23} />
          </Link>
          {count > 0 && (
            <span className="text-sm font-semibold text-ink ml-1">
              {count === 1 ? '1 me gusta' : `${count.toLocaleString('es-AR')} me gusta`}
            </span>
          )}
        </div>

        {caption && (
          <p className="text-sm text-ink-soft leading-snug whitespace-pre-line break-words">
            <span className="font-semibold text-ink mr-1">{post.business_name}</span>
            {larga && !expandida ? `${caption.slice(0, CAPTION_CORTA).trimEnd()}… ` : caption}
            {larga && !expandida && (
              <button onClick={() => setExpandida(true)} className="text-muted font-medium">ver más</button>
            )}
          </p>
        )}

        {post.product_id && post.product_name ? (
          <Link
            href={`/local?id=${post.business_id}&producto=${post.product_id}`}
            onClick={() => { void tap(); onNavigate?.(); }}
            className="mt-3 flex items-center justify-center gap-2 w-full min-h-[48px] rounded-xl bg-brand-500 text-white font-semibold text-sm shadow-md shadow-brand-500/20 active:scale-[0.98] transition"
          >
            <IconoItem size={17} />
            {rubro?.verItem ?? 'Ver producto'}{post.product_price != null && ` · ${formatMoney(Number(post.product_price))}`}
            <span className="sr-only">{post.product_name}</span>
          </Link>
        ) : post.campaign_id && post.campaign_title ? (
          <Link
            href={`/campana?id=${post.campaign_id}`}
            onClick={() => { void tap(); onNavigate?.(); }}
            className="mt-3 flex items-center justify-center gap-2 w-full min-h-[48px] rounded-xl bg-accent-500 text-white font-semibold text-sm active:scale-[0.98] transition"
          >
            <Tag size={16} /> Ver promo: <span className="truncate">{post.campaign_title}</span>
          </Link>
        ) : null}
      </div>
    </article>
  );
}
