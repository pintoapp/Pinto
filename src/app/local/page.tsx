'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, Share2, MessageCircle, MapPin, Clock, ChevronDown, ChevronRight, Plus, Minus,
  ShoppingBag, Grid3x3, UtensilsCrossed, Tag, Store, Trash2, Flag, EyeOff, Lock,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { formatMoney } from '@/lib/money';
import { withBase } from '@/lib/navigation';
import { useCart, iniciarCheckout, rutaLogin } from '@/lib/cart';
import { tap, golpe, error as hapticError } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { BottomSheet } from '@/components/social/BottomSheet';
import { VerifiedBadge } from '@/components/social/VerifiedBadge';
import { PostCard, LogoNegocio } from '@/components/social/PostCard';
import { useFollow, rutaActual, type FeedPost, type BusinessProfileInfo } from '@/components/social/hooks';

/**
 * Página pública de un negocio: /local?id=<uuid> (o ?slug=<slug>).
 *
 * Es el "perfil de Instagram + la tienda" en una sola pantalla: arriba quién
 * es y cómo contactarlo, después sus publicaciones, la carta para pedir y
 * pagar sin salir de la app, y las promos vigentes.
 *
 * Mirar no pide sesión (el link se comparte por WhatsApp y tiene que abrir
 * para cualquiera); seguir, dar like, escribir y pagar sí, y en ese caso se
 * manda a /login con la ruta para volver.
 *
 * Va por query string y no por /local/[id] porque el export estático no
 * puede generar una página por negocio.
 */

type Product = {
  id: string;
  business_id: string;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  category: string | null;
  is_available: boolean;
  sort_order: number;
};

type Hours = { weekday: number; opens_at: string | null; closes_at: string | null; is_closed: boolean };

type Tab = 'posts' | 'carta' | 'promos';

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const POSTS_POR_PAGINA = 24;

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : '');

function LocalInner() {
  const params = useSearchParams();
  const idParam = params.get('id');
  const slugParam = params.get('slug');
  const productoParam = params.get('producto');
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  // ── Negocio ──
  // Se resuelve por id o por slug: los links viejos de la app (y los que ya
  // se compartieron) usan el slug.
  const {
    data: business, isLoading: bizLoading, error: bizError, refetch: refetchBiz, isFetching: bizFetching,
  } = useQuery({
    queryKey: ['local', idParam ?? `slug:${slugParam}`, user?.id],
    queryFn: async () => {
      let q = supabase.from('businesses')
        .select('*, category:business_categories(name, icon), zone:zones(name)');
      q = idParam ? q.eq('id', idParam) : q.eq('slug', slugParam!);
      return (await sb(q.maybeSingle())) as any;
    },
    enabled: !!(idParam || slugParam) && !authLoading,
  });
  const bid: string | undefined = business?.id;

  const { data: perfil, isLoading: perfilLoading } = useQuery({
    queryKey: ['business_profile', bid, user?.id],
    queryFn: async () => (await sb(supabase.rpc('business_profile', { p_business_id: bid }))) as BusinessProfileInfo | null,
    enabled: !!bid,
  });

  const { data: hours } = useQuery({
    queryKey: ['business_hours', bid],
    queryFn: async () => ((await sb(supabase.from('business_hours')
      .select('weekday, opens_at, closes_at, is_closed').eq('business_id', bid!).order('weekday'))) ?? []) as Hours[],
    enabled: !!bid,
    staleTime: 10 * 60_000,
  });

  const { data: products, isLoading: prodLoading } = useQuery({
    queryKey: ['local_products', bid],
    queryFn: async () => ((await sb(supabase.from('products')
      .select('id, business_id, name, description, price, image_url, category, is_available, sort_order')
      .eq('business_id', bid!).eq('is_available', true)
      .order('sort_order').order('name').limit(300))) ?? []) as Product[],
    enabled: !!bid,
  });

  const { data: campaigns, isLoading: campLoading } = useQuery({
    queryKey: ['local_campaigns', bid],
    queryFn: async () => (await sb(supabase.from('campaigns')
      .select('id, title, short_description, banner_image_url, is_featured, ends_at')
      .eq('business_id', bid!).eq('status', 'active')
      .gte('ends_at', new Date().toISOString())
      .order('is_featured', { ascending: false }).order('starts_at'))) ?? [],
    enabled: !!bid,
  });

  const postsQ = useInfiniteQuery({
    queryKey: ['local_posts', bid, user?.id],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }): Promise<FeedPost[]> => {
      let q = supabase.from('business_posts')
        .select('id, media_url, caption, product_id, campaign_id, likes_count, created_at, product:products(name, price, is_available), campaign:campaigns(title, status)')
        .eq('business_id', bid!).eq('kind', 'post')
        .order('created_at', { ascending: false })
        .limit(POSTS_POR_PAGINA);
      if (pageParam) q = q.lt('created_at', pageParam);
      const rows = ((await sb(q)) ?? []) as any[];
      // Los likes propios en una sola consulta por página, no uno por foto.
      let mios = new Set<string>();
      if (user && rows.length) {
        const likes = (await sb(supabase.from('post_likes').select('post_id')
          .eq('user_id', user.id).in('post_id', rows.map(r => r.id)))) as { post_id: string }[] | null;
        mios = new Set((likes ?? []).map(l => l.post_id));
      }
      return rows.map(r => ({
        id: r.id,
        business_id: bid!,
        business_name: business?.name ?? '',
        logo_url: business?.logo_url ?? null,
        is_verified: !!business?.is_verified,
        media_url: r.media_url,
        caption: r.caption,
        // Igual que posts_feed(): un producto sin stock o una promo vencida
        // no ofrecen botón (llevarían a algo que no se puede pedir).
        product_id: r.product?.is_available ? r.product_id : null,
        product_name: r.product?.is_available ? r.product.name : null,
        product_price: r.product?.is_available ? Number(r.product.price) : null,
        campaign_id: r.campaign?.status === 'active' ? r.campaign_id : null,
        campaign_title: r.campaign?.status === 'active' ? r.campaign.title : null,
        likes_count: r.likes_count ?? 0,
        liked: mios.has(r.id),
        following: !!perfil?.following,
        created_at: r.created_at,
      }));
    },
    getNextPageParam: last => (last.length < POSTS_POR_PAGINA ? undefined : last[last.length - 1].created_at),
    enabled: !!bid && !!business,
  });
  const posts = useMemo(() => postsQ.data?.pages.flat() ?? [], [postsQ.data]);

  const follow = useFollow(bid, perfil?.following);
  const cart = useCart(bid);
  const aceptaPedidos = !!perfil?.accepts_orders && !!perfil?.is_public;

  // ── Pestaña ──
  const [tab, setTab] = useState<Tab | null>(null);
  const tabActiva: Tab = tab
    ?? (productoParam ? 'carta'
      : (perfil?.posts ?? 0) > 0 ? 'posts'
      : (perfil?.products ?? 0) > 0 ? 'carta'
      : 'promos');

  // El carrito guardado se alinea con la carta de hoy (precios, stock).
  const { sync } = cart;
  useEffect(() => { if (products) sync(products); }, [products, sync]);

  // Llegó desde "Pedir" en una publicación o historia: se lleva al producto
  // y se lo resalta un momento, para que no haya que buscarlo en la carta.
  const [resaltado, setResaltado] = useState<string | null>(null);
  const yaLlevado = useRef(false);
  useEffect(() => {
    if (!productoParam || !products?.length || yaLlevado.current) return;
    yaLlevado.current = true;
    if (!products.some(p => p.id === productoParam)) return;
    setResaltado(productoParam);
    requestAnimationFrame(() => {
      document.getElementById(`prod-${productoParam}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const t = setTimeout(() => setResaltado(null), 2500);
    return () => clearTimeout(t);
  }, [productoParam, products]);

  // ── UI efímera ──
  const [verHorarios, setVerHorarios] = useState(false);
  const [postAbierto, setPostAbierto] = useState<string | null>(null);
  const [carritoAbierto, setCarritoAbierto] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  // ── Checkout ──
  const [notas, setNotas] = useState('');
  const [entrega, setEntrega] = useState<'pickup' | 'dine_in'>('pickup');
  const [pagando, setPagando] = useState(false);
  const [errorPago, setErrorPago] = useState<string | null>(null);

  // Volver desde Mercado Pago con el botón atrás restaura la página desde
  // el bfcache con `pagando` en true: el botón quedaba trabado para siempre.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setPagando(false); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const pagar = async () => {
    if (!bid || pagando || !cart.items.length) return;
    if (!user) { router.push(rutaLogin(rutaActual())); return; }
    setPagando(true);
    setErrorPago(null);
    void golpe();
    try {
      const r = await iniciarCheckout<{ url?: string; order_id?: string; code?: string }>({
        action: 'order',
        business_id: bid,
        items: cart.items.map(i => ({ product_id: i.product_id, qty: i.qty })),
        notes: notas.trim() || undefined,
        fulfillment: entrega,
      });
      if (!r?.url) throw new Error('Mercado Pago no devolvió el link de pago. Probá de nuevo.');
      // El carrito NO se vacía acá: si volvés de Mercado Pago sin pagar, lo
      // tenés intacto. Lo vacía /pedidos cuando el pago se confirma.
      window.location.href = r.url;
    } catch (e) {
      void hapticError();
      setErrorPago((e as Error).message);
      setPagando(false);
    }
  };

  const compartir = async () => {
    if (!bid) return;
    void tap();
    const url = `${window.location.origin}${withBase(`/local?id=${bid}`)}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: business?.name, text: `Mirá ${business?.name} en Pintó`, url });
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setToast('Link copiado');
    } catch {
      setToast('No se pudo copiar el link');
    }
  };

  const volver = () => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  };

  // ── Estados de la pantalla ──
  if (!idParam && !slugParam) {
    return <NoDisponible titulo="No pudimos abrir el negocio" texto="El link está incompleto." />;
  }
  if (authLoading || bizLoading || (bid && perfilLoading)) return <SkeletonLocal />;
  if (bizError) {
    return (
      <div className="max-w-lg mx-auto">
        <QueryState isLoading={false} error={bizError} onRetry={() => void refetchBiz()} isRetrying={bizFetching}>{null}</QueryState>
      </div>
    );
  }
  // RLS ya oculta los negocios dados de baja; business_profile() devuelve
  // null si tampoco tenés historia con él (pedido, reserva o chat).
  if (!business || !perfil) {
    return (
      <NoDisponible
        titulo="Este negocio ya no está en Pintó"
        texto="Puede que haya cerrado o que haya dejado de usar la app. Hay muchos más para descubrir."
      />
    );
  }

  const cover: string | null = business.cover_image_url ?? business.cover_url ?? null;
  const hoy = new Date().getDay();
  const horarioHoy = hours?.find(h => h.weekday === hoy);
  const seguidores = Math.max(0, perfil.followers + follow.delta);
  const mapsUrl = business.latitude != null && business.longitude != null
    ? `https://www.google.com/maps/search/?api=1&query=${business.latitude},${business.longitude}`
    : business.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(business.address)}` : null;
  const postAbiertoData = postAbierto ? posts.find(p => p.id === postAbierto) : null;
  const mostrarBarra = aceptaPedidos && cart.count > 0;

  return (
    <div className={`max-w-lg mx-auto ${mostrarBarra ? 'pb-28' : 'pb-8'}`}>
      {/* ── Portada ── */}
      <div className="relative">
        {cover ? (
          <div className="h-40 bg-subtle overflow-hidden">
            <img src={cover} alt="" decoding="async" className="w-full h-full object-cover" />
          </div>
        ) : (
          <div className="h-32 bg-gradient-to-br from-brand-200 via-brand-100 to-accent-200 dark:from-brand-900 dark:via-brand-800 dark:to-accent-900" />
        )}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between px-3 pt-3">
          <button onClick={volver} aria-label="Volver" className="min-w-[44px] min-h-[44px] rounded-full bg-black/35 text-white backdrop-blur flex items-center justify-center active:scale-95 transition">
            <ArrowLeft size={20} />
          </button>
          <button onClick={() => void compartir()} aria-label="Compartir negocio" className="min-w-[44px] min-h-[44px] rounded-full bg-black/35 text-white backdrop-blur flex items-center justify-center active:scale-95 transition">
            <Share2 size={19} />
          </button>
        </div>
      </div>

      {/* ── Encabezado ── */}
      <div className="px-4">
        <div className="-mt-10 flex items-end gap-3">
          <span className="rounded-full ring-4 ring-canvas bg-canvas">
            <LogoNegocio url={business.logo_url} nombre={business.name} size={84} />
          </span>
          <div className="flex-1 grid grid-cols-3 text-center pb-1">
            <Stat n={perfil.posts} label="publicaciones" />
            <Stat n={seguidores} label={seguidores === 1 ? 'seguidor' : 'seguidores'} />
            <Stat n={perfil.products} label="productos" />
          </div>
        </div>

        <div className="mt-3">
          <div className="flex items-center gap-1.5">
            <h1 className="text-xl font-display font-bold text-ink leading-tight">{business.name}</h1>
            {business.is_verified && <VerifiedBadge size={18} />}
          </div>
          <p className="text-sm text-muted">
            {[business.category?.name && `${business.category.icon ?? ''} ${business.category.name}`.trim(), business.zone?.name]
              .filter(Boolean).join(' · ')}
          </p>
          {business.description && (
            <p className="text-sm text-ink-soft mt-2 leading-relaxed whitespace-pre-line">{business.description}</p>
          )}
        </div>

        {!perfil.is_public && (
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-subtle p-3 text-xs text-muted">
            <EyeOff size={15} className="shrink-0 mt-0.5" />
            <p>Este negocio no está visible en Pintó ahora. Lo ves porque ya tuviste contacto con él; por ahora no toma pedidos.</p>
          </div>
        )}

        {/* Acciones principales */}
        <div className="mt-4 flex gap-2">
          <button
            onClick={() => void follow.toggle()}
            aria-pressed={follow.siguiendo}
            className={`flex-1 min-h-[44px] rounded-xl text-sm font-semibold transition active:scale-[0.98] ${
              follow.siguiendo
                ? 'bg-subtle text-ink border border-line-strong'
                : 'bg-brand-500 text-white shadow-md shadow-brand-500/25'
            }`}
          >
            {follow.siguiendo ? 'Siguiendo' : 'Seguir'}
          </button>
          <Link
            href={`/mensajes?id=${bid}`}
            onClick={() => void tap()}
            className="flex-1 min-h-[44px] rounded-xl text-sm font-semibold bg-subtle text-ink border border-line-strong flex items-center justify-center gap-1.5 active:scale-[0.98] transition"
          >
            <MessageCircle size={16} /> Mensaje
          </Link>
        </div>

        {/* Datos */}
        <div className="mt-4 space-y-1">
          {business.address && (
            mapsUrl ? (
              <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 min-h-[40px] text-sm text-ink-soft">
                <MapPin size={16} className="text-faint shrink-0" /> <span className="truncate">{business.address}</span>
                <ChevronRight size={14} className="text-faint ml-auto shrink-0" />
              </a>
            ) : (
              <p className="flex items-center gap-2 min-h-[40px] text-sm text-ink-soft"><MapPin size={16} className="text-faint" /> {business.address}</p>
            )
          )}
          {hours && hours.length > 0 && (
            <div>
              <button
                onClick={() => setVerHorarios(v => !v)}
                aria-expanded={verHorarios}
                className="flex items-center gap-2 min-h-[40px] w-full text-sm text-ink-soft text-left"
              >
                <Clock size={16} className="text-faint shrink-0" />
                {!horarioHoy ? 'Ver horarios'
                  : horarioHoy.is_closed ? <span>Hoy <b className="text-red-500 font-semibold">cerrado</b></span>
                  : <span>Hoy {hhmm(horarioHoy.opens_at)}–{hhmm(horarioHoy.closes_at)}</span>}
                <ChevronDown size={14} className={`text-faint ml-auto transition-transform ${verHorarios ? 'rotate-180' : ''}`} />
              </button>
              {verHorarios && (
                <ul className="ml-6 mb-2 space-y-1 text-sm animate-fade-in">
                  {[1, 2, 3, 4, 5, 6, 0].map(d => {
                    const h = hours.find(x => x.weekday === d);
                    return (
                      <li key={d} className={`flex justify-between ${d === hoy ? 'font-semibold text-ink' : 'text-muted'}`}>
                        <span>{DIAS[d]}</span>
                        <span>{!h ? '—' : h.is_closed ? 'Cerrado' : `${hhmm(h.opens_at)}–${hhmm(h.closes_at)}`}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Pestañas ── */}
      <div
        role="tablist"
        aria-label="Contenido del negocio"
        className="sticky z-20 mt-3 grid grid-cols-3 border-b border-line bg-canvas/95 backdrop-blur"
        style={{ top: 'var(--sat, 0px)' }}
      >
        {([
          ['posts', 'Publicaciones', Grid3x3],
          ['carta', 'Carta', UtensilsCrossed],
          ['promos', 'Promos', Tag],
        ] as const).map(([t, label, Icon]) => (
          <button
            key={t}
            role="tab"
            aria-selected={tabActiva === t}
            onClick={() => { void tap(); setTab(t); }}
            className={`min-h-[48px] flex items-center justify-center gap-1.5 text-sm font-medium border-b-2 transition-colors ${
              tabActiva === t ? 'border-ink text-ink' : 'border-transparent text-faint'
            }`}
          >
            <Icon size={16} /> {label}
          </button>
        ))}
      </div>

      {/* ── Publicaciones ── */}
      {tabActiva === 'posts' && (
        <div role="tabpanel" className="animate-fade-in">
          {postsQ.isLoading ? (
            <div className="grid grid-cols-3 gap-0.5 mt-0.5">
              {Array.from({ length: 9 }, (_, i) => <div key={i} className="skeleton aspect-square rounded-none" />)}
            </div>
          ) : postsQ.error && !posts.length ? (
            <QueryState isLoading={false} error={postsQ.error} onRetry={() => void postsQ.refetch()}>{null}</QueryState>
          ) : !posts.length ? (
            <Vacio
              emoji="📸"
              titulo="Todavía no publicó nada"
              texto={follow.siguiendo ? 'Te avisamos cuando suba algo.' : 'Seguilo y te avisamos cuando suba algo.'}
            >
              {!follow.siguiendo && (
                <button onClick={() => void follow.toggle()} className="mt-4 min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
                  Seguir
                </button>
              )}
            </Vacio>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-0.5 mt-0.5">
                {posts.map(p => (
                  <button
                    key={p.id}
                    onClick={() => { void tap(); setPostAbierto(p.id); }}
                    aria-label={p.caption ? `Publicación: ${p.caption.slice(0, 60)}` : 'Ver publicación'}
                    className="relative aspect-square bg-subtle overflow-hidden active:opacity-80"
                  >
                    <img src={p.media_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    {p.product_id && (
                      <span className="absolute top-1.5 right-1.5 rounded-full bg-black/45 p-1 text-white" aria-hidden>
                        <ShoppingBag size={12} />
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {postsQ.hasNextPage && (
                <div className="px-4 pt-3">
                  <button
                    onClick={() => void postsQ.fetchNextPage()}
                    disabled={postsQ.isFetchingNextPage}
                    className="w-full min-h-[44px] text-sm font-medium text-muted bg-surface border border-line rounded-xl disabled:opacity-50"
                  >
                    {postsQ.isFetchingNextPage ? 'Cargando…' : 'Ver más'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Carta ── */}
      {tabActiva === 'carta' && (
        <div role="tabpanel" className="px-4 pt-3 animate-fade-in">
          {!aceptaPedidos && (products?.length ?? 0) > 0 && (
            <div className="mb-3 flex items-start gap-2.5 rounded-xl bg-subtle p-3">
              <Store size={18} className="text-muted shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-medium text-ink">Este negocio todavía no toma pedidos por Pintó</p>
                <p className="text-xs text-muted mt-0.5">
                  Podés ver la carta y los precios, y{' '}
                  <Link href={`/mensajes?id=${bid}`} className="text-brand-500 font-medium">escribirle</Link> para pedir.
                </p>
              </div>
            </div>
          )}
          {prodLoading ? (
            <div className="space-y-3">{[0, 1, 2].map(i => <div key={i} className="skeleton h-20 rounded-xl" />)}</div>
          ) : !products?.length ? (
            <Vacio emoji="🍽️" titulo="Todavía no cargó su carta" texto="Mientras tanto, podés escribirle y preguntar qué tiene.">
              <Link href={`/mensajes?id=${bid}`} className="mt-4 inline-flex items-center min-h-[44px] px-5 rounded-xl bg-subtle border border-line-strong text-sm font-semibold text-ink">
                Mandar mensaje
              </Link>
            </Vacio>
          ) : (
            <Carta
              productos={products}
              aceptaPedidos={aceptaPedidos}
              resaltado={resaltado}
              qtyOf={cart.qtyOf}
              onAdd={p => { void tap(); cart.add(p); }}
              onSetQty={(id, q) => { void tap(); cart.setQty(id, q); }}
            />
          )}
        </div>
      )}

      {/* ── Promos ── */}
      {tabActiva === 'promos' && (
        <div role="tabpanel" className="px-4 pt-3 space-y-2 animate-fade-in">
          {campLoading ? (
            [0, 1].map(i => <div key={i} className="skeleton h-20 rounded-xl" />)
          ) : !campaigns?.length ? (
            <Vacio emoji="🏷️" titulo="No tiene promos activas ahora" texto={follow.siguiendo ? 'Te avisamos cuando publique una.' : 'Seguilo para enterarte cuando lance una.'} />
          ) : (
            campaigns.map((c: any) => (
              <Link
                key={c.id}
                href={`/campana?id=${c.id}`}
                className="flex items-center gap-3 p-3 bg-surface rounded-2xl border border-line shadow-sm active:scale-[0.99] transition"
              >
                {c.banner_image_url ? (
                  <img src={c.banner_image_url} alt="" loading="lazy" decoding="async" className="w-16 h-16 rounded-xl object-cover bg-subtle shrink-0" />
                ) : (
                  <span className="w-16 h-16 rounded-xl bg-brand-50 dark:bg-brand-500/10 flex items-center justify-center text-2xl shrink-0">🏷️</span>
                )}
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-ink truncate">{c.is_featured ? '⭐ ' : ''}{c.title}</p>
                  <p className="text-xs text-muted line-clamp-2">{c.short_description}</p>
                </div>
                <ChevronRight size={16} className="text-faint shrink-0" />
              </Link>
            ))
          )}
        </div>
      )}

      <Link
        href={`/reportar?type=business&id=${bid}`}
        className="flex items-center justify-center gap-1.5 w-full min-h-[44px] mt-6 text-xs font-medium text-faint"
      >
        <Flag size={13} /> Denunciar este negocio
      </Link>

      {/* ── Barra del carrito ── encima del BottomNav (4rem + home indicator). */}
      {mostrarBarra && (
        <div
          className="fixed inset-x-0 z-40 px-4 animate-slide-up"
          style={{ bottom: 'calc(4rem + var(--sab, 0px) + 0.5rem)' }}
        >
          <button
            onClick={() => { void tap(); setErrorPago(null); setCarritoAbierto(true); }}
            className="max-w-lg mx-auto w-full min-h-[52px] rounded-2xl bg-brand-500 text-white shadow-xl shadow-brand-500/30 flex items-center gap-3 px-4 active:scale-[0.98] transition"
          >
            <span className="relative">
              <ShoppingBag size={20} />
              <span className="absolute -top-2 -right-2.5 min-w-[1.2rem] h-[1.2rem] px-1 rounded-full bg-white text-brand-600 text-[0.65rem] font-black flex items-center justify-center">
                {cart.count}
              </span>
            </span>
            <span className="font-semibold">Ver pedido</span>
            <span className="ml-auto font-bold">{formatMoney(cart.total)}</span>
          </button>
        </div>
      )}

      {/* ── Hoja: publicación ── */}
      <BottomSheet open={!!postAbiertoData} onClose={() => setPostAbierto(null)} title={business.name}>
        {postAbiertoData && <PostCard post={postAbiertoData} variant="sheet" onNavigate={() => setPostAbierto(null)} />}
      </BottomSheet>

      {/* ── Hoja: pedido ── */}
      <BottomSheet
        open={carritoAbierto}
        onClose={() => { if (!pagando) setCarritoAbierto(false); }}
        title="Tu pedido"
        labelledBy="titulo-pedido"
        footer={cart.items.length > 0 ? (
          <div>
            {errorPago && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">{errorPago}</p>}
            <button
              onClick={() => void pagar()}
              disabled={pagando}
              className="w-full min-h-[52px] rounded-2xl bg-[#009EE3] text-white font-bold flex items-center justify-center gap-2 disabled:opacity-70 active:scale-[0.98] transition"
            >
              {pagando ? 'Te llevamos a Mercado Pago…' : (
                <>{user ? null : <Lock size={16} />}Pagar con Mercado Pago · {formatMoney(cart.total)}</>
              )}
            </button>
            <p className="text-[0.7rem] text-faint text-center mt-2">
              Podés pagar con tarjeta de crédito, débito o dinero en cuenta. {user ? '' : 'Te vamos a pedir que entres a tu cuenta.'}
            </p>
          </div>
        ) : undefined}
      >
        {cart.items.length === 0 ? (
          <Vacio emoji="🛍️" titulo="Tu pedido está vacío" texto="Agregá algo de la carta para empezar.">
            <button onClick={() => { setCarritoAbierto(false); setTab('carta'); }} className="mt-4 min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
              Ver la carta
            </button>
          </Vacio>
        ) : (
          <div className="space-y-4">
            <ul className="divide-y divide-line">
              {cart.items.map(i => (
                <li key={i.product_id} className="flex items-center gap-3 py-2.5">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-ink truncate">{i.name}</p>
                    <p className="text-xs text-muted">{formatMoney(i.price)} c/u</p>
                  </div>
                  <Stepper
                    qty={i.qty}
                    nombre={i.name}
                    onChange={q => { void tap(); cart.setQty(i.product_id, q); }}
                  />
                  <p className="w-20 text-right text-sm font-semibold text-ink">{formatMoney(i.price * i.qty)}</p>
                </li>
              ))}
            </ul>

            <fieldset>
              <legend className="text-sm font-semibold text-ink mb-2">¿Cómo lo querés?</legend>
              <div className="grid grid-cols-2 gap-2">
                {([['pickup', '🛍️', 'Paso a retirar'], ['dine_in', '🍽️', 'Como ahí']] as const).map(([v, emoji, label]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={entrega === v}
                    onClick={() => { void tap(); setEntrega(v); }}
                    className={`min-h-[52px] rounded-xl border text-sm font-medium flex items-center justify-center gap-2 transition ${
                      entrega === v ? 'border-brand-500 bg-brand-500/10 text-ink' : 'border-line-strong text-muted'
                    }`}
                  >
                    <span aria-hidden>{emoji}</span> {label}
                  </button>
                ))}
              </div>
            </fieldset>

            <label className="block">
              <span className="text-sm font-semibold text-ink">Notas para el local <span className="font-normal text-faint">(opcional)</span></span>
              <textarea
                value={notas}
                onChange={e => setNotas(e.target.value.slice(0, 300))}
                rows={2}
                placeholder="Sin cebolla, para las 13 h…"
                className="mt-1.5 w-full rounded-xl border border-line-strong bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand-400 resize-none"
              />
            </label>

            <div className="flex items-center justify-between text-base">
              <span className="font-semibold text-ink">Total</span>
              <span className="font-bold text-ink">{formatMoney(cart.total)}</span>
            </div>

            <button
              onClick={() => { void tap(); cart.clear(); setCarritoAbierto(false); }}
              className="flex items-center gap-1.5 min-h-[44px] text-xs font-medium text-faint"
            >
              <Trash2 size={13} /> Vaciar pedido
            </button>
          </div>
        )}
      </BottomSheet>

      {toast && (
        <div
          role="status"
          className="fixed inset-x-0 z-[80] flex justify-center px-4 pointer-events-none"
          style={{ bottom: 'calc(4rem + var(--sab, 0px) + 4.5rem)' }}
        >
          <span className="rounded-full bg-ink text-canvas text-sm font-medium px-4 py-2 shadow-lg animate-fade-in">{toast}</span>
        </div>
      )}
    </div>
  );
}

// ─── Piezas ───

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div>
      <p className="font-display font-bold text-lg text-ink leading-tight">{n.toLocaleString('es-AR')}</p>
      <p className="text-[0.7rem] text-muted leading-tight">{label}</p>
    </div>
  );
}

function Stepper({ qty, nombre, onChange }: { qty: number; nombre: string; onChange: (q: number) => void }) {
  return (
    <div className="flex items-center rounded-full border border-line-strong bg-surface shrink-0">
      <button
        onClick={() => onChange(qty - 1)}
        aria-label={qty === 1 ? `Quitar ${nombre}` : `Uno menos de ${nombre}`}
        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-ink active:scale-90 transition"
      >
        {qty === 1 ? <Trash2 size={15} /> : <Minus size={16} />}
      </button>
      <span className="w-6 text-center text-sm font-bold text-ink" aria-live="polite">{qty}</span>
      <button
        onClick={() => onChange(qty + 1)}
        disabled={qty >= 99}
        aria-label={`Uno más de ${nombre}`}
        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-ink disabled:opacity-40 active:scale-90 transition"
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

function Carta({
  productos, aceptaPedidos, resaltado, qtyOf, onAdd, onSetQty,
}: {
  productos: Product[];
  aceptaPedidos: boolean;
  resaltado: string | null;
  qtyOf: (id: string) => number;
  onAdd: (p: Product) => void;
  onSetQty: (id: string, q: number) => void;
}) {
  // Agrupado por categoría respetando el orden que eligió el negocio
  // (sort_order): la primera aparición de cada categoría define su lugar.
  const grupos = useMemo(() => {
    const m = new Map<string, Product[]>();
    for (const p of productos) {
      const k = p.category?.trim() || 'Otros';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(p);
    }
    return Array.from(m.entries());
  }, [productos]);

  return (
    <div className="space-y-5">
      {grupos.map(([cat, items]) => (
        <section key={cat}>
          {grupos.length > 1 && <h3 className="font-display font-bold text-base text-ink mb-1">{cat}</h3>}
          <ul className="divide-y divide-line">
            {items.map(p => {
              const qty = qtyOf(p.id);
              return (
                <li
                  key={p.id}
                  id={`prod-${p.id}`}
                  className={`flex gap-3 py-3 scroll-mt-28 rounded-xl transition-colors duration-700 ${resaltado === p.id ? 'bg-brand-500/15 -mx-2 px-2' : ''}`}
                >
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm text-ink">{p.name}</p>
                    {p.description && <p className="text-xs text-muted mt-0.5 line-clamp-2">{p.description}</p>}
                    <p className="text-sm font-bold text-ink mt-1">{formatMoney(Number(p.price))}</p>
                  </div>
                  <div className="relative shrink-0 flex flex-col items-end justify-between gap-2">
                    {p.image_url ? (
                      <img src={p.image_url} alt="" loading="lazy" decoding="async" className="w-20 h-20 rounded-xl object-cover bg-subtle" />
                    ) : null}
                    {aceptaPedidos && (
                      qty > 0 ? (
                        <Stepper qty={qty} nombre={p.name} onChange={q => onSetQty(p.id, q)} />
                      ) : (
                        <button
                          onClick={() => onAdd(p)}
                          aria-label={`Agregar ${p.name}`}
                          className={`min-h-[40px] px-4 rounded-full bg-brand-500 text-white text-sm font-semibold flex items-center gap-1 shadow-sm active:scale-95 transition ${p.image_url ? '-mt-6 mr-1 ring-2 ring-canvas' : ''}`}
                        >
                          <Plus size={15} /> Agregar
                        </button>
                      )
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Vacio({ emoji, titulo, texto, children }: { emoji: string; titulo: string; texto?: string; children?: React.ReactNode }) {
  return (
    <div className="text-center py-12 px-6">
      <p className="text-4xl mb-2">{emoji}</p>
      <p className="font-medium text-ink-soft">{titulo}</p>
      {texto && <p className="text-sm text-faint mt-1">{texto}</p>}
      {children}
    </div>
  );
}

function NoDisponible({ titulo, texto }: { titulo: string; texto: string }) {
  return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-5xl mb-3">🏪</p>
      <h1 className="font-display font-bold text-lg text-ink">{titulo}</h1>
      <p className="text-sm text-muted mt-1">{texto}</p>
      <div className="flex gap-2 mt-5">
        <Link href="/explorar" className="min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold flex items-center">Explorar negocios</Link>
        <Link href="/" className="min-h-[44px] px-5 rounded-xl border border-line-strong text-sm font-medium text-muted flex items-center">Inicio</Link>
      </div>
    </div>
  );
}

function SkeletonLocal() {
  return (
    <div className="max-w-lg mx-auto" aria-busy="true">
      <span className="sr-only">Cargando negocio…</span>
      <div className="skeleton h-36 rounded-none" />
      <div className="px-4">
        <div className="-mt-10 flex items-end gap-3">
          <div className="skeleton w-[84px] h-[84px] rounded-full ring-4 ring-canvas" />
          <div className="flex-1 grid grid-cols-3 gap-3 pb-1">
            {[0, 1, 2].map(i => <div key={i} className="skeleton h-8" />)}
          </div>
        </div>
        <div className="skeleton h-5 w-1/2 mt-4" />
        <div className="skeleton h-3.5 w-1/3 mt-2" />
        <div className="flex gap-2 mt-4"><div className="skeleton h-11 flex-1 rounded-xl" /><div className="skeleton h-11 flex-1 rounded-xl" /></div>
      </div>
      <div className="grid grid-cols-3 gap-0.5 mt-6">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton aspect-square rounded-none" />)}
      </div>
    </div>
  );
}

export default function LocalPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <LocalInner />
    </Suspense>
  );
}
