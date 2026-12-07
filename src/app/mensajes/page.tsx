'use client';

import { Fragment, useState, useRef, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Send, MessageCircle, ImagePlus, X, Loader2, Check, CheckCheck } from 'lucide-react';
import { useVistoHasta, fueVisto } from '@/lib/chatVisto';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { moderateContent } from '@/lib/moderation';
import { sb } from '@/lib/sb';
import { EmojiPicker } from '@/components/shared/EmojiPicker';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { CamaraCaptura } from '@/components/media/CamaraCaptura';
import { QueryState } from '@/components/shared/QueryState';
import { golpe, error as hapticError } from '@/lib/haptics';

/**
 * Bandeja de mensajes del usuario.
 *
 * Faltaba por completo: desde /campana un usuario podía escribirle a un
 * negocio, pero no tenía ninguna pantalla donde leer la respuesta. Las
 * notificaciones de respuesta apuntaban a /perfil, que tampoco mostraba
 * nada. O sea: la conversación era de ida nada más.
 */
const TOPE_CONVERSACIONES = 300;   // mensajes recientes para armar la lista
const TOPE_HILO = 100;             // historial inicial de una conversación
const LADO_MAX = 1600;             // px del lado largo de una foto del chat
const CALIDAD_JPEG = 0.82;

/**
 * Achica una foto antes de subirla.
 *
 * Una foto de celular pesa 3-8 MB y el bucket corta en 5 MB: sin esto la
 * mitad de las fotos rebotaba, y las que pasaban tardaban un mundo con
 * datos móviles. A 1600 px en JPEG se ven bien en pantalla completa y pesan
 * ~300 KB. El canvas, además, descarta los metadatos EXIF (ubicación GPS
 * incluida), que nadie quiere mandarle a un negocio sin saberlo.
 */
async function comprimirFoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('No pudimos leer esa foto. Probá con otra (JPG o PNG).'));
      i.src = url;
    });
    const escala = Math.min(1, LADO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * escala));
    const h = Math.max(1, Math.round(img.naturalHeight * escala));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Tu navegador no pudo procesar la foto');
    // Fondo blanco: un PNG con transparencia pasado a JPEG queda negro.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('No se pudo comprimir la foto'))), 'image/jpeg', CALIDAD_JPEG);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Msg = {
  id: string;
  business_id: string;
  user_id: string;
  sender_role: 'user' | 'business';
  // Desde 025 un mensaje puede ser solo una foto (message null).
  message: string | null;
  image_url?: string | null;
  is_read: boolean;
  created_at: string;
};

function MensajesUsuarioInner() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  // La conversación abierta sale de la URL (/mensajes?id=<businessId>): así
  // la notificación de respuesta abre el hilo directo, y el botón atrás del
  // sistema (o el gesto en iOS) vuelve a la lista en vez de salir de la app.
  const selectedBusiness = searchParams.get('id');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);

  const {
    data: conversations, isLoading, error: convError, refetch: refetchConvs, isFetching: convFetching,
  } = useQuery({
    queryKey: ['my_conversations', user?.id],
    queryFn: async () => {
      if (!user) return [];
      // Antes se bajaba el historial ENTERO cada 20 s y se contaban los no
      // leídos con un filter() por conversación (O(n²)). Ahora: los últimos
      // N mensajes y una sola pasada.
      const data = await sb(supabase
        .from('business_messages')
        .select('business_id, message, image_url, created_at, is_read, sender_role, business:businesses(name, logo_url)')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(TOPE_CONVERSACIONES));

      const byBusiness = new Map<string, any>();
      for (const msg of data ?? []) {
        let conv = byBusiness.get(msg.business_id);
        if (!conv) {
          conv = { ...msg, unread: 0 };
          byBusiness.set(msg.business_id, conv);
        }
        if (!msg.is_read && msg.sender_role === 'business') conv.unread++;
      }
      return Array.from(byBusiness.values());
    },
    enabled: !!user,
    refetchInterval: 30_000,
  });

  // Conversación nueva (se llega desde /local o una historia con "Responder"):
  // todavía no figura en la lista, así que el encabezado decía "Negocio".
  const enLista = !!conversations?.some((c: any) => c.business_id === selectedBusiness);
  const { data: negocioNuevo } = useQuery({
    queryKey: ['business_name', selectedBusiness],
    queryFn: async () => sb(supabase.from('businesses').select('name, logo_url').eq('id', selectedBusiness!).maybeSingle()),
    enabled: !!selectedBusiness && !!conversations && !enLista,
    staleTime: 10 * 60_000,
  });

  const threadKey = ['my_thread', user?.id, selectedBusiness] as const;
  const { data: thread, error: threadError, isLoading: threadLoading, refetch: refetchThread } = useQuery({
    queryKey: threadKey,
    queryFn: async (): Promise<Msg[]> => {
      if (!user || !selectedBusiness) return [];
      const previo = queryClient.getQueryData<Msg[]>(threadKey);
      const ultimo = previo?.[previo.length - 1]?.created_at;

      if (previo && ultimo) {
        // Sondeo incremental: sólo lo que llegó después del último mensaje
        // que ya tenemos. Antes cada 10 s se volvía a bajar el hilo entero.
        const nuevos = (await sb(supabase.from('business_messages')
          .select('*')
          .eq('user_id', user.id).eq('business_id', selectedBusiness)
          .gt('created_at', ultimo)
          .order('created_at', { ascending: true })
          .limit(TOPE_HILO))) as Msg[] | null;
        if (!nuevos?.length) return previo;
        const ids = new Set(previo.map(m => m.id));
        return [...previo, ...nuevos.filter(m => !ids.has(m.id))];
      }

      // Primera carga: los últimos N, dados vuelta para mostrarlos en orden.
      const data = (await sb(supabase.from('business_messages')
        .select('*')
        .eq('user_id', user.id).eq('business_id', selectedBusiness)
        .order('created_at', { ascending: false })
        .limit(TOPE_HILO))) as Msg[] | null;
      return (data ?? []).reverse();
    },
    enabled: !!user && !!selectedBusiness,
    refetchInterval: 10_000,
  });

  // Marcar como leído FUERA del queryFn: antes el UPDATE corría en cada
  // sondeo aunque no hubiera nada nuevo. Ahora sólo cuando aparece algo sin
  // leer del negocio.
  const hayNoLeidos = !!thread?.some(m => m.sender_role === 'business' && !m.is_read);
  // Hasta dónde leyó el negocio mis mensajes (el visto).
  const { data: vistoHasta } = useVistoHasta({ businessId: selectedBusiness, userId: user?.id, autor: 'user' });
  const ultimoMio = thread?.filter(m => m.sender_role === 'user').at(-1)?.id;
  useEffect(() => {
    if (!user || !selectedBusiness || !hayNoLeidos) return;
    let activo = true;
    void supabase.from('business_messages')
      .update({ is_read: true })
      .eq('user_id', user.id).eq('business_id', selectedBusiness)
      .eq('sender_role', 'business').eq('is_read', false)
      .then(({ error: err }) => {
        if (!activo || err) return;
        queryClient.setQueryData<Msg[]>(['my_thread', user.id, selectedBusiness], prev =>
          prev?.map(m => (m.sender_role === 'business' ? { ...m, is_read: true } : m)));
        void queryClient.invalidateQueries({ queryKey: ['my_conversations', user.id] });
      });
    return () => { activo = false; };
  }, [user, selectedBusiness, hayNoLeidos, queryClient]);

  // Solo baja solo si ya estabas abajo: si subiste a releer algo viejo,
  // el refetch periódico te tiraba de vuelta al fondo cada pocos segundos.
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance < 150) chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread]);

  const send = useMutation({
    mutationFn: async (texto: string) => {
      if (!user || !selectedBusiness || !texto.trim()) return;
      const check = moderateContent(texto);
      if (!check.ok) throw new Error(check.reason);
      const { error: err } = await supabase.from('business_messages').insert({
        business_id: selectedBusiness,
        user_id: user.id,
        sender_role: 'user',
        message: texto.trim(),
      });
      if (err) throw err;
    },
    onSuccess: () => {
      setMessage(''); setError('');
      void refetchThread();
      void queryClient.invalidateQueries({ queryKey: ['my_conversations'] });
    },
    onError: (err: any) => setError(err?.message ?? 'No se pudo enviar'),
  });

  // Enter mientras el envío anterior seguía en vuelo mandaba el mismo
  // mensaje dos veces.
  const enviar = () => {
    if (send.isPending || !message.trim()) return;
    send.mutate(message);
  };

  // ── Fotos ──
  const [camara, setCamara] = useState(false);
  const [fotoAbierta, setFotoAbierta] = useState<string | null>(null);

  const sendFoto = useMutation({
    mutationFn: async (file: File) => {
      if (!user || !selectedBusiness) return;
      if (!file.type.startsWith('image/')) throw new Error('Solo se pueden mandar fotos');
      const blob = await comprimirFoto(file);
      // La carpeta tiene que ser el uid: la política chat_media_insert (025)
      // solo deja subir a <auth.uid()>/…
      const path = `${user.id}/${Date.now()}.jpg`;
      const { error: upErr } = await supabase.storage.from('chat-media')
        .upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (upErr) throw new Error('No se pudo subir la foto. Revisá tu conexión.');
      const { data: pub } = supabase.storage.from('chat-media').getPublicUrl(path);
      const { error: err } = await supabase.from('business_messages').insert({
        business_id: selectedBusiness,
        user_id: user.id,
        sender_role: 'user',
        message: null,
        image_url: pub.publicUrl,
      });
      if (err) {
        // Sin el mensaje la foto queda huérfana en el bucket: se borra.
        void supabase.storage.from('chat-media').remove([path]);
        throw err;
      }
    },
    onSuccess: () => {
      setError('');
      void golpe();
      void refetchThread();
      void queryClient.invalidateQueries({ queryKey: ['my_conversations'] });
    },
    onError: (err: any) => { void hapticError(); setError(err?.message ?? 'No se pudo enviar la foto'); },
  });

  const elegirFoto = (f: File) => {
    if (f && !sendFoto.isPending) sendFoto.mutate(f);
  };

  // Visor de foto: Escape cierra.
  useEffect(() => {
    if (!fotoAbierta) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setFotoAbierta(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [fotoAbierta]);

  const volver = () => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  };

  if (authLoading) return <PageSpinner />;

  if (!user) {
    return (
      <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <MessageCircle size={48} className="text-gray-200 mb-4" />
        <p className="text-muted mb-3">Iniciá sesión para ver tus mensajes</p>
        <Link href="/login" className="min-h-[44px] inline-flex items-center text-brand-500 font-medium">Iniciar sesión</Link>
      </div>
    );
  }

  if (selectedBusiness) {
    const current = conversations?.find((c: any) => c.business_id === selectedBusiness);
    const nombreNegocio: string = (current?.business as any)?.name ?? (negocioNuevo as any)?.name ?? 'Negocio';
    return (
      // Alto = pantalla dinámica (dvh: descuenta la barra de Safari y el
      // teclado) menos el notch, el BottomNav y el home indicator. Con
      // 100vh - 60px el input quedaba debajo de la barra de abajo en iOS.
      <div
        className="max-w-lg mx-auto flex flex-col"
        style={{ height: 'calc(100dvh - 4rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))' }}
      >
        <header className="flex items-center gap-3 px-4 py-3 border-b border-line bg-surface sticky z-10" style={{ top: 'var(--sat, 0px)' }}>
          <button
            onClick={() => { if (window.history.length > 1) router.back(); else router.replace('/mensajes'); }}
            aria-label="Volver a mis mensajes"
            className="-m-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"
          ><ArrowLeft size={20} /></button>
          {/* Tocar el negocio lleva a su página: lo que ofrece, publicaciones, promos. */}
          <Link href={`/local?id=${selectedBusiness}`} className="flex items-center gap-3 min-w-0 min-h-[44px]">
            <div className="w-8 h-8 rounded-full bg-accent-100 flex items-center justify-center text-sm shrink-0" aria-hidden>🏪</div>
            <h1 className="font-bold text-sm truncate">{nombreNegocio}</h1>
          </Link>
        </header>

        <div ref={scrollBoxRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-2" aria-live="polite">
          {threadLoading ? (
            <PageSpinner fullScreen={false} onRetry={() => void refetchThread()} />
          ) : threadError && !thread?.length ? (
            <div className="text-center py-10">
              <p className="text-sm text-muted">No se pudo cargar la conversación</p>
              <button onClick={() => void refetchThread()} className="mt-2 min-h-[44px] text-sm font-medium text-brand-500">Reintentar</button>
            </div>
          ) : !thread?.length ? (
            <div className="text-center py-10 px-6 text-faint">
              <p className="text-3xl mb-2">👋</p>
              <p className="text-sm">Escribile a {nombreNegocio}: preguntá por un producto, un horario o mandale una foto.</p>
            </div>
          ) : thread?.map((msg) => (
            <Fragment key={msg.id}>
            <div className={`flex ${msg.sender_role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[75%] rounded-2xl text-sm ${msg.image_url ? 'p-1' : 'px-3.5 py-2'} ${
                msg.sender_role === 'user'
                  ? 'bg-brand-500 text-white rounded-br-md'
                  : 'bg-subtle text-ink rounded-bl-md'
              }`}>
                {msg.image_url && (
                  <button onClick={() => setFotoAbierta(msg.image_url!)} aria-label="Ver foto" className="block">
                    <img
                      src={msg.image_url}
                      alt="Foto enviada en el chat"
                      loading="lazy"
                      decoding="async"
                      className="rounded-xl max-h-72 w-auto max-w-full object-cover bg-black/5"
                    />
                  </button>
                )}
                {msg.message && <p className={`break-words ${msg.image_url ? 'px-2.5 pt-1.5' : ''}`}>{msg.message}</p>}
                <p className={`text-[0.7rem] mt-0.5 flex items-center justify-end gap-1 ${msg.image_url ? 'px-2.5 pb-1' : ''} ${msg.sender_role === 'user' ? 'text-white/80' : 'text-faint'}`}>
                  {new Date(msg.created_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
                  {msg.sender_role === 'user' && (fueVisto(msg.created_at, vistoHasta)
                    ? <CheckCheck size={13} className="text-sky-200" aria-label="Visto" />
                    : <Check size={13} aria-label="Enviado" />)}
                </p>
              </div>
            </div>
            {msg.id === ultimoMio && fueVisto(msg.created_at, vistoHasta) && (
              <p className="text-right text-[0.65rem] text-faint -mt-1 pr-1">Visto</p>
            )}
            </Fragment>
          ))}
          <div ref={chatEndRef} />
        </div>

        {/* Sin safe-bottom: el contenedor ya termina arriba del BottomNav, que
            es el que absorbe el home indicator. */}
        <div className="px-4 py-3 border-t border-line bg-surface">
          {error && <p role="alert" className="text-xs text-red-500 mb-2">{error}</p>}
          {sendFoto.isPending && <p role="status" className="text-xs text-muted mb-2">Enviando foto…</p>}
          <div className="flex items-center gap-1">
            <EmojiPicker onPick={e => setMessage(m => m + e)} />
            <CamaraCaptura
              open={camara}
              onClose={() => setCamara(false)}
              onCapture={elegirFoto}
              title={`Foto para ${nombreNegocio}`}
            />
            <button
              onClick={() => setCamara(true)}
              disabled={sendFoto.isPending}
              aria-label="Mandar una foto"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-muted rounded-xl disabled:opacity-40 active:scale-95 transition"
            >
              {sendFoto.isPending ? <Loader2 size={20} className="animate-spin" /> : <ImagePlus size={20} />}
            </button>
            <input
              type="text" value={message} onChange={e => { setMessage(e.target.value); setError(''); }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar(); } }}
              placeholder="Escribí tu consulta..."
              aria-label="Mensaje"
              enterKeyHint="send"
              className="flex-1 min-w-0 px-4 py-2.5 rounded-xl border border-line-strong text-sm focus:border-brand-400 outline-none"
            />
            <button onClick={enviar} disabled={!message.trim() || send.isPending}
              aria-label="Enviar"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-brand-500 text-white rounded-xl disabled:opacity-40 active:scale-95 transition">
              <Send size={18} />
            </button>
          </div>
        </div>

        {fotoAbierta && (
          <div
            className="fixed inset-0 z-[70] bg-black flex items-center justify-center animate-fade-in"
            role="dialog"
            aria-modal="true"
            aria-label="Foto"
            onClick={() => setFotoAbierta(null)}
            style={{ paddingTop: 'var(--sat, 0px)', paddingBottom: 'var(--sab, 0px)' }}
          >
            <img src={fotoAbierta} alt="Foto del chat" className="max-w-full max-h-full object-contain" />
            <button
              onClick={() => setFotoAbierta(null)}
              aria-label="Cerrar foto"
              autoFocus
              className="absolute right-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-white"
              style={{ top: 'calc(0.5rem + var(--sat, 0px))' }}
            >
              <X size={26} />
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto pb-20">
      <header className="flex items-center gap-3 px-4 pt-6 pb-3">
        <button onClick={volver} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <div>
          <h1 className="text-xl font-display font-bold">💬 Mis mensajes</h1>
          <p className="text-sm text-faint">Tus consultas a los negocios</p>
        </div>
      </header>

      <QueryState
        isLoading={isLoading}
        error={convError}
        onRetry={() => void refetchConvs()}
        isRetrying={convFetching}
        isEmpty={!conversations?.length}
        emptyIcon="📭"
        emptyTitle="Todavía no escribiste a ningún negocio"
        emptyText="Desde la ficha de una promo podés consultarle al local"
      >
        <div className="px-4 space-y-2">
          {conversations?.map((conv: any) => (
            <button
              key={conv.business_id}
              onClick={() => router.push(`/mensajes?id=${encodeURIComponent(conv.business_id)}`)}
              className="flex items-center gap-3 p-4 bg-surface rounded-2xl border border-line shadow-sm w-full text-left hover:shadow-md transition"
            >
              <div className="w-10 h-10 rounded-full bg-accent-100 flex items-center justify-center shrink-0" aria-hidden>🏪</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-sm truncate">{(conv.business as any)?.name ?? 'Negocio'}</p>
                  <p className="text-[0.7rem] text-faint shrink-0 ml-2">
                    {new Date(conv.created_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}
                  </p>
                </div>
                <p className="text-xs text-faint truncate mt-0.5">{conv.message ?? (conv.image_url ? '📷 Foto' : '')}</p>
              </div>
              {conv.unread > 0 && (
                <span
                  className="bg-red-500 text-white text-[0.7rem] font-black rounded-full min-w-[1.25rem] h-5 px-1 flex items-center justify-center shrink-0"
                  aria-label={`${conv.unread} sin leer`}
                >
                  {conv.unread}
                </span>
              )}
            </button>
          ))}
        </div>
      </QueryState>
    </div>
  );
}

export default function MensajesUsuarioPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <MensajesUsuarioInner />
    </Suspense>
  );
}
