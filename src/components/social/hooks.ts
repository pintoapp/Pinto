'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { rutaLogin } from '@/lib/volver';
import { tap, error as hapticError } from '@/lib/haptics';
import type { MediaType } from '@/types/database';

/** Una publicación tal como la devuelve posts_feed() (025, 034). */
export type FeedPost = {
  id: string;
  business_id: string;
  business_name: string;
  logo_url: string | null;
  is_verified: boolean;
  media_url: string;
  /**
   * 031. posts_feed() (025) todavía no lo devuelve: puede faltar, y entonces
   * esVideo() decide por la extensión del archivo.
   */
  media_type?: MediaType | null;
  caption: string | null;
  product_id: string | null;
  product_name: string | null;
  product_price: number | null;
  campaign_id: string | null;
  campaign_title: string | null;
  likes_count: number;
  liked: boolean;
  following: boolean;
  created_at: string;
  /**
   * 034: los videos vencen a las 24 h. posts_feed() lo devuelve desde la
   * 034; la grilla del local puede no traerlo, y entonces se calcula desde
   * created_at (videoVencido / ChipVence).
   */
  expires_at?: string | null;
};

/** Perfil armado del negocio (business_profile() en 025). */
export type BusinessProfileInfo = {
  followers: number;
  posts: number;
  products: number;
  following: boolean;
  is_public: boolean;
};

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';

/**
 * Ruta actual SIN el prefijo de GitHub Pages.
 *
 * Se lee de window y no de useSearchParams porque estos hooks se usan en
 * la portada, que no está envuelta en <Suspense>: con el export estático,
 * useSearchParams fuera de Suspense rompe el build.
 */
export function rutaActual(): string {
  if (typeof window === 'undefined') return '/';
  const { pathname, search } = window.location;
  const sinBase = BASE && pathname.startsWith(BASE) ? pathname.slice(BASE.length) || '/' : pathname;
  return `${sinBase}${search}`;
}

/**
 * Aplica un cambio a una publicación en todos los cachés donde puede estar
 * (el feed de la portada y la grilla del local). Sin esto, el like hecho en
 * la hoja del local "desaparecía" al volver a la portada hasta el próximo
 * refetch.
 */
function parchearPosts(qc: QueryClient, postId: string, fn: (p: FeedPost) => FeedPost) {
  for (const key of [['posts_feed'], ['local_posts']]) {
    qc.setQueriesData<InfiniteData<FeedPost[]>>({ queryKey: key }, old => old && {
      ...old,
      pages: old.pages.map(page => page.map(p => (p.id === postId ? fn(p) : p))),
    });
  }
}

/**
 * Seguir / dejar de seguir, optimista.
 *
 * El botón cambia en el acto; si la base dice que no, vuelve atrás con una
 * vibración de error. Esperar la respuesta para pintar el "Siguiendo" se
 * siente roto con 3G.
 */
export function useFollow(businessId: string | null | undefined, inicial: boolean | undefined) {
  const { user } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [optimista, setOptimista] = useState<boolean | null>(null);
  const enVuelo = useRef(false);

  // Cuando llega el valor real del servidor, se suelta el optimista.
  useEffect(() => { if (!enVuelo.current) setOptimista(null); }, [inicial]);

  const siguiendo = optimista ?? !!inicial;
  // Diferencia a sumarle al contador del servidor mientras no se refresca.
  const delta = optimista == null || optimista === !!inicial ? 0 : optimista ? 1 : -1;

  const toggle = useCallback(async () => {
    if (!businessId || enVuelo.current) return;
    if (!user) { router.push(rutaLogin(rutaActual())); return; }
    const nuevo = !(optimista ?? !!inicial);
    enVuelo.current = true;
    setOptimista(nuevo);
    void tap();
    const { error } = nuevo
      ? await supabase.from('business_follows').insert({ user_id: user.id, business_id: businessId })
      : await supabase.from('business_follows').delete().eq('user_id', user.id).eq('business_id', businessId);
    enVuelo.current = false;
    // 23505 = ya lo seguía (doble toque desde otra pantalla): no es un error.
    if (error && error.code !== '23505') {
      void hapticError();
      setOptimista(null);
      return;
    }
    qc.setQueryData<BusinessProfileInfo | null>(['business_profile', businessId, user.id], p => p && {
      ...p,
      following: nuevo,
      followers: Math.max(0, p.followers + (p.following === nuevo ? 0 : nuevo ? 1 : -1)),
    });
    qc.setQueriesData<InfiniteData<FeedPost[]>>({ queryKey: ['posts_feed'] }, old => old && {
      ...old,
      pages: old.pages.map(page => page.map(p => (p.business_id === businessId ? { ...p, following: nuevo } : p))),
    });
    // La barra de historias ordena por "seguidos primero": que lo recalcule.
    void qc.invalidateQueries({ queryKey: ['stories_bar'] });
  }, [businessId, user, router, qc, optimista, inicial]);

  return { siguiendo, delta, toggle };
}

/**
 * Me gusta, optimista. `like()` solo suma (el doble toque nunca quita un
 * like, igual que en Instagram); `toggle()` es el corazón.
 */
export function useLike(post: Pick<FeedPost, 'id' | 'liked' | 'likes_count'>) {
  const { user } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [estado, setEstado] = useState({ liked: post.liked, count: post.likes_count });
  const enVuelo = useRef(false);

  useEffect(() => {
    if (!enVuelo.current) setEstado({ liked: post.liked, count: post.likes_count });
  }, [post.liked, post.likes_count]);

  const cambiar = useCallback(async (nuevo: boolean) => {
    if (enVuelo.current) return;
    if (!user) { router.push(rutaLogin(rutaActual())); return; }
    const antes = estado;
    if (antes.liked === nuevo) return;
    enVuelo.current = true;
    setEstado({ liked: nuevo, count: Math.max(0, antes.count + (nuevo ? 1 : -1)) });
    void tap();
    const { error } = nuevo
      ? await supabase.from('post_likes').insert({ post_id: post.id, user_id: user.id })
      : await supabase.from('post_likes').delete().eq('post_id', post.id).eq('user_id', user.id);
    enVuelo.current = false;
    if (error && error.code !== '23505') {
      void hapticError();
      setEstado(antes);
      return;
    }
    parchearPosts(qc, post.id, p => ({ ...p, liked: nuevo, likes_count: Math.max(0, antes.count + (nuevo ? 1 : -1)) }));
  }, [user, router, qc, post.id, estado]);

  return {
    liked: estado.liked,
    count: estado.count,
    toggle: () => void cambiar(!estado.liked),
    like: () => void cambiar(true),
  };
}
