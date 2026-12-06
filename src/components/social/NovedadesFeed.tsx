'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { PostCard } from './PostCard';
import type { FeedPost } from './hooks';
import { useAhora } from '@/components/media/Video';
import { videoVencido } from '@/components/media/media';

const POR_PAGINA = 10;

/**
 * "Novedades de los negocios": el feed de publicaciones en la portada.
 *
 * Paginado por fecha (keyset) y no por offset: si un negocio publica
 * mientras scrolleás, con offset la página siguiente repetiría una
 * publicación. Con `p_before` = la última que ya tenés, nunca.
 *
 * Carga sola al acercarse al final (IntersectionObserver), con el botón
 * "Ver más" de respaldo para lectores de pantalla y navegadores viejos.
 */
export function NovedadesFeed() {
  const { user } = useAuth();

  const { data, isLoading, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    // El usuario va en la clave: `liked` y `following` dependen de quién mira.
    queryKey: ['posts_feed', user?.id ?? 'anon'],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => ((await sb(supabase.rpc('posts_feed', {
      p_before: pageParam,
      p_limit: POR_PAGINA,
      p_only_following: false,
    }))) ?? []) as FeedPost[],
    getNextPageParam: last => (last.length < POR_PAGINA ? undefined : last[last.length - 1].created_at),
    staleTime: 60_000,
  });

  const centinela = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = centinela.current;
    if (!el || !hasNextPage || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(entries => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: '600px 0px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Los videos vencidos (034) no se muestran aunque sigan en el caché.
  const ahora = useAhora();
  const posts = (data?.pages.flat() ?? []).filter(p => !videoVencido(p, p.media_url, ahora));

  return (
    <section className="px-4 pb-8" aria-labelledby="novedades-titulo">
      <h2 id="novedades-titulo" className="font-display font-bold text-lg text-ink mb-3">Novedades de los negocios</h2>

      {isLoading ? (
        <div className="space-y-4" aria-busy="true">
          {[0, 1].map(i => (
            <div key={i} className="bg-surface border border-line rounded-2xl overflow-hidden">
              <div className="flex items-center gap-2.5 p-3">
                <div className="skeleton w-9 h-9 rounded-full" />
                <div className="skeleton h-3.5 w-32" />
              </div>
              <div className="skeleton w-full aspect-[4/5] rounded-none" />
              <div className="p-3 space-y-2"><div className="skeleton h-3 w-3/4" /><div className="skeleton h-3 w-1/2" /></div>
            </div>
          ))}
        </div>
      ) : error && !posts.length ? (
        <div className="text-center py-8">
          <p className="text-sm text-muted">No pudimos cargar las novedades</p>
          <button onClick={() => void refetch()} className="mt-2 min-h-[44px] px-4 text-sm font-medium text-brand-500">Reintentar</button>
        </div>
      ) : !posts.length ? (
        <div className="text-center py-10 px-6 bg-surface border border-line rounded-2xl">
          <p className="text-4xl mb-2">📸</p>
          <p className="font-medium text-ink-soft">Todavía no hay publicaciones</p>
          <p className="text-sm text-faint mt-1">Descubrí negocios de tu zona y seguilos para ver lo que suben.</p>
          <Link href="/explorar" className="mt-4 inline-flex items-center min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
            Explorar negocios
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {posts.map(p => <PostCard key={p.id} post={p} />)}
          <div ref={centinela} aria-hidden />
          {hasNextPage ? (
            <button
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              className="w-full min-h-[44px] text-sm font-medium text-muted bg-surface border border-line rounded-xl disabled:opacity-50"
            >
              {isFetchingNextPage ? 'Cargando…' : 'Ver más'}
            </button>
          ) : (
            <p className="text-center text-xs text-faint py-2">Estás al día ✨</p>
          )}
        </div>
      )}
    </section>
  );
}
