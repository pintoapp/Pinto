'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Clock, Eye, Heart, ImagePlus, Send, Trash2 } from 'lucide-react';
import type { BusinessPost } from '@/types/database';
import { CamaraCaptura } from '@/components/media/CamaraCaptura';
import { VideoMiniatura, useAhora } from '@/components/media/Video';
import {
  duracionVideo, esVideo, formatoVideo, pesoLegible, validarVideo, videoVencido, type MediaKind,
} from '@/components/media/media';
import { supabase } from '@/lib/supabase';
import { sbList } from '@/lib/sb';
import { useMyBusiness } from '@/lib/business';
import { useRubro } from '@/lib/rubro';
import { formatMoney } from '@/lib/money';
import { moderateContent } from '@/lib/moderation';
import { exito, error as hapticError, tap, aviso } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { SkeletonLista } from '@/components/shared/Skeleton';
import {
  ABOVE_NAV, Banner, BusinessGate, ConfirmSheet, PageHeader,
  errMsg, haceCuanto, prepareImage, uploadBusinessMedia,
} from '@/components/business/kit';

/**
 * Publicar: el reemplazo del "subo una historia a Instagram".
 *
 * Publicación = queda en el perfil y en el feed de quienes siguen al
 * negocio (y les llega un aviso, como mucho uno cada 12 h, ver 025).
 * Historia = 24 h en la barra de arriba de la portada.
 *
 * Una publicación puede llevar un botón: si se engancha a un producto o a
 * una promo, el cliente ve "Ver en la carta" (o "Ver servicio"…, según el
 * rubro) / "Ver promo" debajo de la
 * foto. En Pintó no se vende: el botón lleva gente al local.
 */

type Kind = 'post' | 'story';
type Post = BusinessPost;

/** Duración máxima de un video según dónde va (031). */
const MAX_SEG: Record<Kind, number> = { post: 30, story: 15 };

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';
const MAX_CAPTION = 1000;

function PublicarInner() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const rubro = useRubro(business);
  const bid = business?.id;

  const [kind, setKind] = useState<Kind>('post');
  const [original, setOriginal] = useState<Blob | null>(null);
  const [processed, setProcessed] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [caption, setCaption] = useState('');
  const [link, setLink] = useState<string>(''); // 'p:<id>' | 'c:<id>' | ''
  const [formError, setFormError] = useState('');
  const [published, setPublished] = useState<Kind | null>(null);
  const [toDelete, setToDelete] = useState<Post | null>(null);
  const [camara, setCamara] = useState(false);
  // Un video llega ya comprimido por la cámara (720p, ~1 Mbps, ≤ 10 MB) y
  // se sube sin recorte: se guarda el archivo, su URL local para la vista
  // previa y la duración, que decide si entra como historia (15 s) o solo
  // como publicación (30 s).
  const [video, setVideo] = useState<{ file: File; url: string; segundos: number } | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  videoUrlRef.current = video?.url ?? null;
  useEffect(() => () => { if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current); }, []);

  const elegido = (file: File, tipo: MediaKind) => {
    setFormError('');
    setPublished(null);
    if (video) URL.revokeObjectURL(video.url);
    if (tipo === 'image') { setVideo(null); setOriginal(file); return; }
    setOriginal(null);
    const url = URL.createObjectURL(file);
    setVideo({ file, url, segundos: NaN });
    // La cámara ya validó el tope; acá solo se guarda la duración para
    // avisar si después se cambia a "Historia".
    duracionVideo(file)
      .then((d) => setVideo((v) => (v && v.url === url ? { ...v, segundos: d } : v)))
      .catch(() => undefined);
  };
  const videoLargo = !!video && Number.isFinite(video.segundos) && video.segundos > MAX_SEG[kind] + 0.5;
  const hayMedio = !!processed || !!video;

  // ---- Compartido desde otra app (share target del service worker) ----
  //
  // El worker guardó la foto en Cache Storage y redirigió acá con
  // ?compartido=1. Se toma la primera imagen, se precarga el texto y se
  // borran las entradas: si quedaban, la próxima vez que el dueño abría
  // Publicar le aparecía la foto de la semana pasada.
  useEffect(() => {
    if (params.get('compartido') !== '1') return;
    let cancelled = false;
    (async () => {
      try {
        if (typeof caches === 'undefined') return;
        const cache = await caches.open('pinto-share');
        const metaRes = await cache.match(`${BASE}/__share/meta`);
        const meta = metaRes ? ((await metaRes.json()) as { count?: number; text?: string }) : { count: 0, text: '' };
        const first = await cache.match(`${BASE}/__share/0`);
        const blob = first ? await first.blob() : null;
        if (!cancelled) {
          if (blob && blob.size) setOriginal(blob);
          if (meta.text) setCaption(meta.text.slice(0, MAX_CAPTION));
        }
        const count = Math.max(meta.count ?? 0, 1);
        await Promise.all([
          cache.delete(`${BASE}/__share/meta`),
          ...Array.from({ length: count }, (_, i) => cache.delete(`${BASE}/__share/${i}`)),
        ]);
      } catch { /* sin Cache Storage: el editor queda vacío y el dueño elige la foto */ }
      finally {
        if (!cancelled) router.replace('/negocio/publicar/');
      }
    })();
    return () => { cancelled = true; };
  }, [params, router]);

  // Recorte según el tipo: cuadrada para publicación, 9:16 para historia.
  // Se recorta desde el original cada vez para no perder calidad al cambiar.
  useEffect(() => {
    if (!original) { setProcessed(null); setPreview(null); return; }
    let cancelled = false;
    let url: string | null = null;
    setProcessing(true);
    prepareImage(original, { aspect: kind === 'post' ? 1 : 9 / 16 })
      .then((b) => {
        if (cancelled) return;
        url = URL.createObjectURL(b);
        setProcessed(b);
        setPreview(url);
      })
      .catch((e) => { if (!cancelled) { setFormError(errMsg(e, 'No se pudo usar esa foto')); setOriginal(null); } })
      .finally(() => { if (!cancelled) setProcessing(false); });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [original, kind]);

  const productsQ = useQuery({
    queryKey: ['products', 'owner', bid],
    queryFn: () => sbList<{ id: string; name: string; price: number; is_available: boolean; sort_order: number }>(
      supabase.from('products').select('*').eq('business_id', bid!)
        .order('sort_order', { ascending: true }).order('created_at', { ascending: true })),
    // Misma clave que el catálogo: si el dueño viene de cargar un producto, ya está en caché.
    enabled: !!bid,
  });

  const campaignsQ = useQuery({
    queryKey: ['my_campaigns', 'active', bid],
    queryFn: () => sbList<{ id: string; title: string }>(
      supabase.from('campaigns').select('id, title').eq('business_id', bid!).eq('status', 'active')
        .order('created_at', { ascending: false })),
    enabled: !!bid,
  });

  const postsKey = ['business_posts', 'owner', bid] as const;
  const postsQ = useQuery({
    queryKey: postsKey,
    queryFn: () => sbList<Post>(
      supabase.from('business_posts').select('*').eq('business_id', bid!)
        .order('created_at', { ascending: false }).limit(30)),
    enabled: !!bid,
  });

  const products = useMemo(() => (productsQ.data ?? []).filter((p) => p.is_available), [productsQ.data]);
  const campaigns = campaignsQ.data ?? [];

  const publish = useMutation({
    mutationFn: async () => {
      if (!processed && !video) throw new Error('Elegí una foto o un video');
      const text = caption.trim();
      if (text.length > MAX_CAPTION) throw new Error(`El texto puede tener hasta ${MAX_CAPTION} letras`);
      const mod = moderateContent(text);
      if (!mod.ok) throw new Error(mod.reason);

      const prefix = kind === 'post' ? 'post' : 'historia';
      let url: string;
      if (video) {
        const err = await validarVideo(video.file, MAX_SEG[kind]);
        if (err) throw new Error(kind === 'story' && /durar/.test(err) ? `Las historias en video pueden durar hasta ${MAX_SEG.story} segundos` : err);
        const fmt = formatoVideo(video.file)!;
        url = await uploadBusinessMedia(bid!, video.file, prefix, fmt);
      } else {
        url = await uploadBusinessMedia(bid!, processed!, prefix);
      }
      const { error: e } = await supabase.from('business_posts').insert({
        business_id: bid!,
        kind,
        media_url: url,
        media_type: video ? 'video' : 'image',
        caption: text || null,
        product_id: link.startsWith('p:') ? link.slice(2) : null,
        campaign_id: link.startsWith('c:') ? link.slice(2) : null,
      });
      if (e) throw e;
    },
    onMutate: () => setFormError(''),
    onSuccess: () => {
      void exito();
      setPublished(kind);
      setOriginal(null);
      if (video) URL.revokeObjectURL(video.url);
      setVideo(null);
      setCaption('');
      setLink('');
      void queryClient.invalidateQueries({ queryKey: postsKey });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    onError: (e) => { void hapticError(); setFormError(errMsg(e, 'No se pudo publicar')); },
  });

  const remove = useMutation({
    mutationFn: async (p: Post) => {
      const { error: e } = await supabase.from('business_posts').delete().eq('id', p.id);
      if (e) throw e;
      // El archivo también: si no, el bucket se llena de fotos y videos huérfanos.
      // Si falla no importa, la publicación ya no se ve.
      const marker = '/business-media/';
      const i = p.media_url.indexOf(marker);
      if (i >= 0) {
        const path = decodeURIComponent(p.media_url.slice(i + marker.length).split('?')[0]);
        await supabase.storage.from('business-media').remove([path]).catch(() => null);
      }
    },
    onMutate: async (p) => {
      await queryClient.cancelQueries({ queryKey: postsKey });
      const prev = queryClient.getQueryData<Post[]>(postsKey);
      queryClient.setQueryData<Post[]>(postsKey, (old) => (old ?? []).filter((x) => x.id !== p.id));
      setToDelete(null);
      return { prev };
    },
    onError: (e, _p, ctx) => {
      void hapticError();
      if (ctx?.prev) queryClient.setQueryData(postsKey, ctx.prev);
      setFormError(errMsg(e, 'No se pudo borrar'));
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: postsKey }); },
  });

  const left = MAX_CAPTION - caption.length;
  // Los videos vencidos (034) ya no tienen archivo: no se listan.
  const ahora = useAhora();
  const posts = useMemo(
    () => (postsQ.data ?? []).filter((p) => !videoVencido(p, p.media_url, ahora)),
    [postsQ.data, ahora],
  );

  return (
    <div className="max-w-lg mx-auto pb-[calc(9rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader title="Publicar" subtitle="Fotos y promos para tus seguidores" />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
      >
        <div className="px-4 space-y-4">
          {published && (
            <Banner tone="ok" title={published === 'post' ? '¡Publicado!' : '¡Historia arriba!'} onClose={() => setPublished(null)}>
              {published === 'post'
                ? 'Ya está en tu página y en el feed de quienes te siguen.'
                : 'Se ve 24 horas en la barra de historias de la portada.'}
            </Banner>
          )}
          {formError && <Banner tone="error" onClose={() => setFormError('')}>{formError}</Banner>}

          {/* Tipo */}
          <div role="radiogroup" aria-label="Tipo de publicación" className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-subtle">
            {(['post', 'story'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => { void tap(); setKind(k); }}
                className={`min-h-[44px] rounded-xl text-sm font-semibold transition ${kind === k ? 'bg-surface text-ink shadow-sm' : 'text-muted'}`}
              >
                {k === 'post' ? 'Publicación' : 'Historia (24 h)'}
              </button>
            ))}
          </div>

          {/* Foto o video */}
          {video ? (
            <div
              className={`relative mx-auto w-full overflow-hidden rounded-3xl bg-black ${
                kind === 'post' ? 'aspect-square' : 'aspect-[9/16] max-w-[min(100%,20rem)]'
              }`}
            >
              <video
                src={video.url}
                controls
                playsInline
                loop
                muted
                aria-label="Vista previa del video"
                className="absolute inset-0 w-full h-full object-cover"
              />
              <button
                type="button"
                onClick={() => setCamara(true)}
                disabled={publish.isPending}
                className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 text-white text-xs font-semibold px-3 min-h-[36px] disabled:opacity-50"
              >
                <Camera size={14} /> Cambiar
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setCamara(true)}
              disabled={publish.isPending}
              className={`relative mx-auto block w-full overflow-hidden rounded-3xl border border-dashed border-line-strong bg-subtle ${
                kind === 'post' ? 'aspect-square' : 'aspect-[9/16] max-w-[min(100%,20rem)]'
              }`}
              aria-label={preview ? 'Cambiar foto o video' : 'Sacar o elegir una foto o un video'}
            >
              {preview ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={preview} alt="Vista previa" className="absolute inset-0 w-full h-full object-cover" />
                  <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 text-white text-xs font-semibold px-3 py-2">
                    <Camera size={14} /> Cambiar
                  </span>
                </>
              ) : processing ? (
                <span className="absolute inset-0 skeleton" />
              ) : (
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted px-6 text-center">
                  <ImagePlus size={36} className="text-brand-500" />
                  <span className="font-semibold text-ink">Sacá o elegí una foto o un video</span>
                  <span className="text-xs">
                    {kind === 'post'
                      ? `La foto se recorta cuadrada; el video, hasta 30 segundos. ${rubro.ejemploPost}`
                      : `Foto vertical o video de hasta 15 segundos. Ideal para lo que pasa hoy: “${rubro.ejemploHistoria}”`}
                  </span>
                </span>
              )}
            </button>
          )}
          {video && (
            <p className="flex items-center justify-center gap-1.5 text-xs text-muted">
              <Clock size={13} aria-hidden /> Los videos se borran a las 24 h.
            </p>
          )}
          {videoLargo && (
            <Banner tone="error">
              Las historias en video pueden durar hasta {MAX_SEG.story} segundos. Elegí uno más corto o subilo como publicación.
            </Banner>
          )}

          {/* Texto */}
          <label className="block">
            <span className="block text-sm font-semibold text-ink-soft mb-1.5">Texto</span>
            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={MAX_CAPTION}
              rows={3}
              placeholder={kind === 'post' ? 'Contá qué es, el precio, hasta cuándo…' : 'Algo corto, se lee en 3 segundos'}
              className="w-full px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-brand-400 resize-none"
            />
            {left < 100 && <span className="block text-xs text-faint mt-1 text-right">{left} letras</span>}
          </label>

          {/* Vínculo */}
          {(products.length > 0 || campaigns.length > 0) && (
            <label className="block">
              <span className="block text-sm font-semibold text-ink-soft mb-1.5">Botón debajo de la foto (opcional)</span>
              <select
                value={link}
                onChange={(e) => setLink(e.target.value)}
                className="w-full min-h-[48px] px-3 rounded-xl border border-line-strong bg-surface text-ink text-[16px]"
              >
                <option value="">Sin botón</option>
                {products.length > 0 && (
                  <optgroup label={`Mostrar algo de ${rubro.elCatalogo}`}>
                    {products.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name} · {formatMoney(Number(p.price))}</option>)}
                  </optgroup>
                )}
                {campaigns.length > 0 && (
                  <optgroup label="Ver una promo">
                    {campaigns.map((c) => <option key={c.id} value={`c:${c.id}`}>{c.title}</option>)}
                  </optgroup>
                )}
              </select>
              <span className="block text-xs text-faint mt-1">Debajo de la foto aparece “{rubro.verItem}” o “Ver promo”: tus seguidores ven el precio sin escribirte.</span>
            </label>
          )}

          {productsQ.isSuccess && products.length === 0 && campaigns.length === 0 && (
            <p className="text-xs text-muted">
              💡 Si cargás tu <Link href="/negocio/catalogo/" className="font-semibold text-brand-600 underline">catálogo</Link>,
              cada publicación puede llevar un botón “{rubro.verItem}” con el precio.
            </p>
          )}

          {/* Recientes */}
          <section className="pt-4">
            <h2 className="font-display font-bold text-ink mb-2">Lo que publicaste</h2>
            {postsQ.isLoading ? (
              <SkeletonLista cuantos={2} variante="fila" />
            ) : postsQ.error ? (
              <Banner tone="error" title="No pudimos cargar tus publicaciones">
                <button onClick={() => { void postsQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
              </Banner>
            ) : !posts.length ? (
              <div className="text-center py-8 px-4 rounded-3xl border border-dashed border-line-strong">
                <p className="text-4xl mb-2">📸</p>
                <p className="text-sm text-muted">
                  Todavía no publicaste nada. Los negocios que publican seguido aparecen más en el feed y suman seguidores.
                </p>
              </div>
            ) : (
              <ul className="space-y-2">
                {posts.map((p) => <PostRow key={p.id} post={p} onDelete={() => { void aviso(); setToDelete(p); }} />)}
              </ul>
            )}
          </section>
        </div>

        {/* Botón fijo */}
        <div className="fixed inset-x-0 z-30 px-4 pb-3 pointer-events-none" style={{ bottom: ABOVE_NAV }}>
          <div className="max-w-lg mx-auto pointer-events-auto">
            <button
              type="button"
              onClick={() => { if (!hayMedio) { setCamara(true); return; } publish.mutate(); }}
              disabled={processing || publish.isPending || videoLargo}
              className="w-full min-h-[52px] flex items-center justify-center gap-2 rounded-2xl bg-brand-500 text-white font-bold shadow-lg shadow-brand-500/30 active:scale-[0.98] transition disabled:opacity-60"
            >
              {publish.isPending
                ? (video ? `Subiendo video (${pesoLegible(video.file.size)})…` : 'Publicando…')
                : !hayMedio
                  ? <><ImagePlus size={18} /> Sacar o elegir</>
                  : <><Send size={18} /> {kind === 'post' ? 'Publicar' : 'Subir historia'}</>}
            </button>
          </div>
        </div>
      </BusinessGate>

      <CamaraCaptura
        open={camara}
        onClose={() => setCamara(false)}
        onCapture={elegido}
        allowVideo
        maxVideoSeconds={MAX_SEG[kind]}
        title={kind === 'post' ? 'Nueva publicación' : 'Nueva historia'}
      />

      <ConfirmSheet
        open={!!toDelete}
        title={toDelete?.kind === 'story' ? '¿Borrar la historia?' : '¿Borrar la publicación?'}
        confirmLabel="Borrar"
        danger
        busy={remove.isPending}
        onCancel={() => setToDelete(null)}
        onConfirm={() => { if (toDelete) remove.mutate(toDelete); }}
      >
        <p>Desaparece de tu página y del feed. Los me gusta y las vistas se pierden.</p>
      </ConfirmSheet>

    </div>
  );
}

function PostRow({ post: p, onDelete }: { post: Post; onDelete: () => void }) {
  const expired = p.kind === 'story' && !!p.expires_at && new Date(p.expires_at).getTime() < Date.now();
  return (
    <li className="flex items-center gap-3 p-2.5 rounded-2xl border border-line bg-surface shadow-sm">
      {esVideo(p.media_type, p.media_url) ? (
        <span className={`relative shrink-0 rounded-xl overflow-hidden bg-subtle ${p.kind === 'story' ? 'w-11 h-16' : 'w-16 h-16'} ${expired ? 'opacity-50' : ''}`}>
          <VideoMiniatura
            src={p.media_url}
            className="w-full h-full object-cover"
            iconSize={12}
            // Las historias ya dicen abajo cuántas horas les quedan.
            expiresAt={p.kind === 'post' ? p.expires_at : undefined}
            createdAt={p.kind === 'post' ? p.created_at : undefined}
          />
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={p.media_url}
          alt=""
          loading="lazy"
          className={`shrink-0 rounded-xl object-cover bg-subtle ${p.kind === 'story' ? 'w-11 h-16' : 'w-16 h-16'} ${expired ? 'opacity-50' : ''}`}
        />
      )}
      <div className="flex-1 min-w-0">
        <p className="text-[0.65rem] font-bold uppercase text-faint">
          {p.kind === 'story' ? (expired ? 'Historia vencida' : 'Historia') : 'Publicación'} · {haceCuanto(p.created_at)}
        </p>
        <p className="text-sm text-ink truncate">{p.caption || <span className="text-faint">Sin texto</span>}</p>
        <p className="flex items-center gap-3 text-xs text-muted mt-0.5">
          {p.kind === 'story'
            ? <span className="inline-flex items-center gap-1"><Eye size={12} /> {p.views_count} vistas</span>
            : <span className="inline-flex items-center gap-1"><Heart size={12} /> {p.likes_count} me gusta</span>}
          {p.kind === 'story' && !expired && p.expires_at && (
            <span className="inline-flex items-center gap-1"><Clock size={12} /> {horasRestantes(p.expires_at)}</span>
          )}
        </p>
      </div>
      <button
        type="button"
        onClick={onDelete}
        aria-label="Borrar"
        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-faint active:bg-subtle"
      >
        <Trash2 size={18} />
      </button>
    </li>
  );
}

function horasRestantes(iso: string): string {
  const h = Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 3_600_000));
  return h <= 1 ? 'queda menos de 1 h' : `quedan ${h} h`;
}

export default function PublicarPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <PublicarInner />
    </Suspense>
  );
}
