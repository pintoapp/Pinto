'use client';

import { useState, useRef, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { ArrowLeft, Camera, X, Eye } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { CamaraCaptura } from '@/components/media/CamaraCaptura';
import { ChipVence, VideoMiniatura, useAhora } from '@/components/media/Video';
import { esVideo, formatoVideo, pesoLegible, validarVideo, videoVencido, type MediaKind } from '@/components/media/media';

/** Lado mayor de la foto subida. Alcanza para verla a pantalla completa. */
const MAX_LADO = 1600;
/** Fotos por tanda en la grilla. */
const FOTOS_PAGE = 60;
/** Duración máxima de un video de la juntada (031). */
const MAX_VIDEO_SEG = 30;

/**
 * Reduce la foto en el teléfono antes de subirla: lado mayor MAX_LADO, JPEG.
 *
 * Antes se subía el original y se cortaba en 5 MB: una foto normal de un
 * celular actual (12-50 MP, 4-12 MB) directamente no entraba, y las que sí
 * entraban pesaban varios MB por cabeza en la grilla. Achicada queda en
 * unos 300-600 KB sin diferencia visible en pantalla.
 *
 * createImageBitmap + object URL en vez de FileReader/dataURL: no arma un
 * string base64 de 10 MB en memoria, que en iPhones viejos cerraba la
 * pestaña.
 */
async function comprimirFoto(file: File, maxLado = MAX_LADO, quality = 0.82): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo leer la imagen. Probá con otra foto (JPG o PNG).'));
      el.src = url;
    });
    const ratio = Math.min(maxLado / Math.max(img.naturalWidth, img.naturalHeight), 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No se pudo procesar la imagen.');
    // Fondo blanco: un PNG con transparencia pasado a JPEG quedaría negro.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    // Liberar el canvas enseguida: en iOS la memoria de canvas es escasa.
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) throw new Error('No se pudo procesar la imagen.');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Data URL de un blob (sólo para el respaldo sin Storage). */
function blobADataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function FotosInner() {
  const searchParams = useSearchParams();
  const planId = searchParams.get('id');
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [uploading, setUploading] = useState<false | string>(false);
  const [camara, setCamara] = useState(false);
  const [abierta, setAbierta] = useState<{
    url: string; video: boolean; expiresAt?: string | null; createdAt?: string | null;
  } | null>(null);
  const [subiendoVideo, setSubiendoVideo] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [limite, setLimite] = useState(FOTOS_PAGE);

  // Con límite: el álbum de un plan concurrido no puede bajar cientos de
  // filas de una vez. keepPreviousData evita que "Ver más" vacíe la grilla.
  const { data: filas, isPending, isError, refetch, isFetching } = useQuery({
    queryKey: ['plan_photos', planId, limite],
    queryFn: async () => {
      const data = await sb(supabase.from('plan_photos')
        .select('*, user:profiles!user_id(full_name)')
        .eq('plan_id', planId)
        .order('created_at', { ascending: false })
        .limit(limite));
      return data ?? [];
    },
    enabled: !!planId,
    placeholderData: keepPreviousData,
  });
  const hayMas = (filas?.length ?? 0) >= limite;
  // Los videos vencen a las 24 h (034) y su archivo se borra: los vencidos
  // se esconden aunque el barrido de la base todavía no los haya sacado.
  const ahora = useAhora();
  const photos = filas?.filter((p: any) => !videoVencido(p, p.photo_url, ahora));

  /** Cuántas personas vio cada foto. */
  const { data: viewCounts } = useQuery({
    queryKey: ['photo_views', planId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('photo_view_counts', { p_plan_id: planId });
      if (error) throw error;
      const map: Record<string, number> = {};
      for (const row of (data ?? []) as { photo_id: string; views: number }[]) {
        map[row.photo_id] = row.views;
      }
      return map;
    },
    enabled: !!planId,
  });

  // Al abrir el álbum se marcan todas como vistas de una sola vez. Una
  // petición por foto sería una ráfaga de 20 requests cada vez que alguien
  // entra a mirar.
  const markedRef = useRef(false);
  useEffect(() => {
    if (markedRef.current || !photos?.length || !user) return;
    markedRef.current = true;
    const ids = photos.filter((p: any) => p.user_id !== user.id).map((p: any) => p.id);
    if (ids.length) void supabase.rpc('mark_photos_seen', { p_photo_ids: ids });
  }, [photos, user]);

  // Si el video abierto vence mientras se mira, el visor se cierra.
  useEffect(() => {
    if (abierta?.video && videoVencido({ media_type: 'video', expires_at: abierta.expiresAt, created_at: abierta.createdAt }, abierta.url, ahora)) {
      setAbierta(null);
    }
  }, [abierta, ahora]);

  // Visor: Escape cierra.
  useEffect(() => {
    if (!abierta) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setAbierta(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [abierta]);

  /**
   * Video: llega ya comprimido por la cámara (720p, ~1 Mbps, ≤ 10 MB) y
   * vence a las 24 h (034). Sin respaldo en data URL: un video no entra en
   * una columna de texto.
   */
  const subirVideo = async (file: File) => {
    if (!user || !planId) return;
    setUploading(`Subiendo video (${pesoLegible(file.size)})…`);
    setSubiendoVideo(true);
    setUploadError('');
    try {
      const err = await validarVideo(file, MAX_VIDEO_SEG);
      if (err) throw new Error(err);
      const { contentType, ext } = formatoVideo(file)!;
      const path = `${planId}/${user.id}_${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from('plan-photos')
        .upload(path, file, { upsert: false, contentType });
      if (upErr) throw new Error('No se pudo subir el video. Revisá tu conexión y probá de nuevo.');
      const { data: { publicUrl } } = supabase.storage.from('plan-photos').getPublicUrl(path);
      const { error: insertErr } = await supabase.from('plan_photos').insert({
        plan_id: planId, user_id: user.id, photo_url: publicUrl, media_type: 'video',
      });
      if (insertErr) {
        void supabase.storage.from('plan-photos').remove([path]);
        throw insertErr;
      }
      queryClient.invalidateQueries({ queryKey: ['plan_photos', planId] });
    } catch (err: any) {
      console.error(err);
      setUploadError(err?.message || 'Error al subir el video');
    } finally {
      setUploading(false);
      setSubiendoVideo(false);
    }
  };

  const handleCapture = (file: File, kind: MediaKind) => {
    if (kind === 'video') void subirVideo(file);
    else void handleUpload(file);
  };

  const handleUpload = async (file: File) => {
    if (!file || !user || !planId) return;
    setUploading('Subiendo…');
    setUploadError('');
    try {
      let photoUrl = '';

      if (!file.type.startsWith('image/')) throw new Error('Elegí una imagen.');
      // Se achica antes de subir: así entran las fotos grandes del teléfono.
      const comprimida = await comprimirFoto(file);
      if (comprimida.size > 5 * 1024 * 1024) {
        throw new Error('La foto no puede superar los 5 MB');
      }
      // La ruta repetía el nombre del bucket ("plan-photos/<plan>/..."), así
      // que la carpeta [1] era 'plan-photos' y no el id del plan. Por eso la
      // policy de borrado de Storage nunca coincidía y los archivos quedaban
      // huérfanos en el bucket para siempre.
      const path = `${planId}/${user.id}_${Date.now()}.jpg`;
      const { error: upErr } = await supabase.storage
        .from('plan-photos')
        .upload(path, comprimida, { upsert: true, contentType: 'image/jpeg' });

      if (!upErr) {
        const { data: { publicUrl } } = supabase.storage.from('plan-photos').getPublicUrl(path);
        photoUrl = publicUrl;
      } else {
        // El fallback metía la imagen entera como data URL en una columna text
        // de Postgres: cientos de KB por fila, devueltos enteros en cada
        // listado. Se comprime más fuerte y se corta si aun así no entra.
        console.warn('[fotos] falló Storage, se usa data URL comprimida:', upErr.message);
        photoUrl = await blobADataUrl(await comprimirFoto(file, 640, 0.6));
        if (photoUrl.length > 200_000) {
          throw new Error('No se pudo subir la foto. Probá con una imagen más chica.');
        }
      }

      const { error: insertErr } = await supabase.from('plan_photos').insert({
        plan_id: planId, user_id: user.id, photo_url: photoUrl, media_type: 'image',
      });
      if (insertErr) throw insertErr;

      queryClient.invalidateQueries({ queryKey: ['plan_photos', planId] });
    } catch (err: any) {
      console.error(err);
      setUploadError(err?.message || 'Error al subir la foto');
    } finally {
      setUploading(false);
    }
  };

  const borrarFoto = async (p: { id: string; photo_url?: string | null; media_type?: string | null }) => {
    if (!confirm(esVideo(p.media_type, p.photo_url) ? '¿Borrar este video?' : '¿Borrar esta foto?')) return;
    setDeleting(p.id);
    setUploadError('');
    try {
      // Antes no se miraba el error: si RLS lo rechazaba, la foto seguía
      // ahí y encima se borraba el archivo de Storage.
      const { error: delErr } = await supabase.from('plan_photos').delete().eq('id', p.id);
      if (delErr) throw new Error('No se pudo borrar la foto. Probá de nuevo.');
      // Antes solo se borraba la fila: el archivo seguía público en Storage
      // indefinidamente.
      const marker = '/plan-photos/';
      const url = String(p.photo_url ?? '');
      const idx = url.indexOf(marker);
      if (idx >= 0) {
        const objectPath = url.slice(idx + marker.length).split('?')[0];
        const { error: rmErr } = await supabase.storage.from('plan-photos').remove([decodeURIComponent(objectPath)]);
        // La fila ya no está: un archivo huérfano lo levanta la limpieza
        // de 015, no vale la pena asustar a nadie.
        if (rmErr) console.warn('[fotos] no se pudo borrar el archivo:', rmErr.message);
      }
    } catch (err: any) {
      setUploadError(err?.message || 'No se pudo borrar la foto.');
    } finally {
      setDeleting(null);
      queryClient.invalidateQueries({ queryKey: ['plan_photos', planId] });
    }
  };

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => router.back()} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <div className="flex-1">
          <h1 className="text-lg font-display font-bold">📸 Fotos de la juntada</h1>
          <p className="text-xs text-muted">{photos?.length ?? 0}{hayMas ? '+' : ''} fotos</p>
        </div>
        <button
          type="button"
          onClick={() => setCamara(true)}
          disabled={!!uploading}
          aria-label="Sacar o elegir una foto o un video"
          className="flex items-center gap-1.5 px-3 min-h-[44px] bg-brand-500 text-white rounded-xl text-sm font-medium disabled:opacity-50"
        >
          <Camera size={14} /> {uploading ? 'Subiendo…' : 'Subir'}
        </button>
      </header>

      <div className="px-4">
        {uploading && (
          <p role="status" className="text-sm text-muted mb-3">
            {uploading}
            {subiendoVideo && <span className="block text-xs">⏳ Los videos se borran a las 24 h.</span>}
          </p>
        )}
        {uploadError && (
          <div className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-2 rounded-xl mb-3">
            ❌ {uploadError}
          </div>
        )}
        {isError && !photos ? (
          <div className="text-center py-16">
            <p className="text-muted mb-3">No se pudieron cargar las fotos.</p>
            <button onClick={() => void refetch()} className="min-h-[44px] px-5 rounded-full bg-brand-500 text-white font-bold text-sm">
              Reintentar
            </button>
          </div>
        ) : isPending ? (
          <div className="text-center py-16 text-faint text-sm">Cargando fotos...</div>
        ) : photos?.length === 0 ? (
          <div className="text-center py-16 text-faint">
            <p className="text-4xl mb-3">📷</p>
            <p className="font-medium">No hay fotos todavía</p>
            <p className="text-sm mt-1">¡Sé el primero en subir una foto o un video!</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {photos?.map((p: any) => (
              <div key={p.id} className="relative rounded-xl overflow-hidden aspect-square group bg-subtle">
                <button
                  type="button"
                  onClick={() => setAbierta({
                    url: p.photo_url, video: esVideo(p.media_type, p.photo_url), expiresAt: p.expires_at, createdAt: p.created_at,
                  })}
                  aria-label={esVideo(p.media_type, p.photo_url) ? 'Ver video' : 'Ver foto'}
                  className="absolute inset-0 w-full h-full"
                >
                  {esVideo(p.media_type, p.photo_url)
                    ? <VideoMiniatura src={p.photo_url} className="w-full h-full object-cover" expiresAt={p.expires_at} createdAt={p.created_at} />
                    : <img src={p.photo_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />}
                </button>
                <div className="pointer-events-none absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/60 to-transparent p-2 flex items-end justify-between gap-1">
                  <p className="text-white text-[0.6rem] font-medium truncate">{p.user?.full_name}</p>
                  {/* Solo a quien la subió le interesa cuánta gente la vio */}
                  {p.user_id === user?.id && (viewCounts?.[p.id] ?? 0) > 0 && (
                    <span className="flex items-center gap-0.5 text-white/90 text-[0.6rem] font-medium shrink-0">
                      <Eye size={10} /> {viewCounts?.[p.id]}
                    </span>
                  )}
                </div>
                {/* Siempre visible en pantallas táctiles: con opacity-0 +
                    group-hover el botón no existía en el teléfono. Sólo con
                    mouse se esconde hasta el hover. */}
                {p.user_id === user?.id && (
                  <button
                    onClick={() => void borrarFoto(p)}
                    disabled={deleting === p.id}
                    aria-label={esVideo(p.media_type, p.photo_url) ? 'Borrar video' : 'Borrar foto'}
                    className="absolute top-0 right-0 w-11 h-11 flex items-center justify-center transition disabled:opacity-50 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <span className="w-7 h-7 bg-black/60 text-white rounded-full flex items-center justify-center">
                      <X size={14} />
                    </span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {hayMas && (
          <button
            onClick={() => setLimite(l => l + FOTOS_PAGE)}
            disabled={isFetching}
            className="w-full min-h-[44px] mt-3 rounded-xl border border-line-strong bg-surface text-sm text-muted disabled:opacity-50"
          >
            {isFetching ? 'Cargando...' : 'Ver más fotos'}
          </button>
        )}
      </div>

      <CamaraCaptura
        open={camara}
        onClose={() => setCamara(false)}
        onCapture={handleCapture}
        allowVideo
        maxVideoSeconds={MAX_VIDEO_SEG}
        title="Momento de la juntada"
      />

      {abierta && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={abierta.video ? 'Video' : 'Foto'}
          className="fixed inset-0 z-[80] bg-black flex items-center justify-center"
          onClick={() => setAbierta(null)}
        >
          {abierta.video ? (
            <video
              src={abierta.url}
              controls
              autoPlay
              playsInline
              loop
              onClick={e => e.stopPropagation()}
              className="max-w-full max-h-full"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={abierta.url} alt="" className="max-w-full max-h-full object-contain" />
          )}
          {abierta.video && (
            <ChipVence
              expiresAt={abierta.expiresAt}
              createdAt={abierta.createdAt}
              className="absolute left-3 top-[calc(1.1rem+var(--sat,0px))] !text-xs !px-2.5 !py-1.5"
            />
          )}
          <button
            type="button"
            onClick={() => setAbierta(null)}
            autoFocus
            aria-label="Cerrar"
            className="absolute right-2 w-11 h-11 flex items-center justify-center text-white"
            style={{ top: 'calc(0.5rem + var(--sat, 0px))' }}
          >
            <X size={26} />
          </button>
        </div>
      )}
    </div>
  );
}

export default function PlanFotosPage() {
  return <Suspense fallback={<PageSpinner />}><FotosInner /></Suspense>;
}
