'use client';

import { Fragment, useState, useRef, useEffect, useLayoutEffect, Suspense } from 'react';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Send, Check, CheckCheck, X } from 'lucide-react';
import { useVistoHasta, fueVisto } from '@/lib/chatVisto';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/sb';
import { EmojiPicker } from '@/components/shared/EmojiPicker';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { useMyBusiness } from '@/lib/business';
import { moderateContent } from '@/lib/moderation';
import { golpe, error as hapticError, tap } from '@/lib/haptics';

/** Una fila por conversación, como la devuelve business_inbox() (023). */
interface InboxRow {
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
  last_message: string;
  last_sender_role: 'user' | 'business';
  last_at: string;
  unread: number;
}

interface Msg {
  id: string;
  user_id: string;
  sender_role: 'user' | 'business';
  message: string | null;
  /** Foto que mandó el cliente (o el negocio). Antes no se pedía y el negocio no la veía. */
  image_url?: string | null;
  created_at: string;
  is_read: boolean;
}

/**
 * Respuestas rápidas.
 *
 * La mayoría de las consultas son las mismas tres preguntas ("¿tienen
 * lugar?", "¿hasta qué hora?", "¿sigue la promo?"). Escribir lo mismo desde
 * el mostrador con una mano ocupada es lo que hace que el negocio no
 * conteste. Un toque las carga en el campo; se pueden editar antes de mandar.
 */
const QUICK_REPLIES = [
  '¡Hola! ¿En qué te ayudo?',
  'Sí, tenemos lugar',
  'Te esperamos 🙌',
  'Sí, la promo sigue vigente',
  'Hoy estamos completos, ¿te sirve otro día?',
];

function NegocioMensajesInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  // Igual que en /mensajes: la conversación abierta vivía solo en estado
  // local, así que la notificación de consulta nueva dejaba al negocio en
  // la lista. Ahora se enlaza con /negocio/mensajes?user=<userId>.
  const [selectedChat, setSelectedChat] = useState<string | null>(
    () => searchParams.get('user'),
  );

  const { business, isLoading: loadingBusiness, error: businessError, refetch: refetchBusiness, isFetching: fetchingBusiness } = useMyBusiness();

  // Bandeja: antes bajaba TODO el historial cada 10 s y contaba los no
  // leídos con un filter() por conversación (O(n²) en el teléfono). Ahora
  // la base devuelve una fila por conversación con su contador.
  const inbox = useQuery({
    queryKey: ['biz_inbox', business?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_inbox', { p_business_id: business!.id });
      if (error) throw error;
      return (data ?? []) as InboxRow[];
    },
    enabled: !!business,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });

  if (loadingBusiness) return <PageSpinner />;
  if (businessError) {
    return (
      <div className="max-w-lg mx-auto">
        <QueryState isLoading={false} error={businessError} onRetry={() => { void refetchBusiness(); }} isRetrying={fetchingBusiness}>{null}</QueryState>
      </div>
    );
  }
  if (!business) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-5xl mb-3">🏪</p>
      <p className="text-muted font-medium mb-1">Todavía no creaste tu negocio</p>
      <p className="text-sm text-faint mb-6">Cuando lo crees vas a poder recibir consultas de clientes acá</p>
      <button onClick={() => router.push('/negocio/nuevo')}
        className="px-6 min-h-[44px] bg-accent-500 text-white rounded-xl font-medium shadow-md">Crear mi negocio</button>
    </div>
  );

  if (selectedChat) {
    const chatUser = inbox.data?.find(c => c.user_id === selectedChat);
    return (
      <ChatThread
        key={selectedChat}
        businessId={business.id}
        userId={selectedChat}
        userName={chatUser?.full_name ?? 'Usuario'}
        unread={chatUser?.unread ?? 0}
        onBack={() => {
          setSelectedChat(null);
          router.replace('/negocio/mensajes');
          void queryClient.invalidateQueries({ queryKey: ['biz_inbox', business.id] });
        }}
      />
    );
  }

  // Conversations list
  return (
    <div className="max-w-lg mx-auto pb-20">
      <header className="px-4 pt-6 pb-3">
        <h1 className="text-xl font-display font-bold">💬 Mensajes</h1>
        <p className="text-sm text-faint">Consultas de clientes sobre tus promos</p>
      </header>

      {/* Sin rama de error, un fallo de red se veía como "Sin mensajes" y el
          negocio creía que nadie le había escrito. */}
      <QueryState
        isLoading={inbox.isLoading}
        error={inbox.error}
        onRetry={() => { void inbox.refetch(); }}
        isRetrying={inbox.isFetching}
        isEmpty={!inbox.data?.length}
        emptyIcon="📭"
        emptyTitle="Sin mensajes aún"
        emptyText="Cuando un usuario te consulte por una promo, vas a verlo acá"
      >
        <div className="px-4 space-y-2">
          {inbox.data?.map(conv => (
            <button
              key={conv.user_id}
              onClick={() => { void tap(); setSelectedChat(conv.user_id); router.replace(`/negocio/mensajes?user=${conv.user_id}`); }}
              className="flex items-center gap-3 p-4 bg-surface rounded-2xl border border-line shadow-sm w-full text-left hover:shadow-md transition"
            >
              <Avatar name={conv.full_name} url={conv.avatar_url} size="w-10 h-10" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <p className={`text-sm truncate ${conv.unread > 0 ? 'font-black' : 'font-bold'}`}>{conv.full_name ?? 'Usuario'}</p>
                  <p className="text-[0.55rem] text-faint shrink-0">{new Date(conv.last_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}</p>
                </div>
                <p className="text-xs text-faint truncate mt-0.5">
                  {conv.last_sender_role === 'business' ? 'Vos: ' : ''}{conv.last_message || '📷 Foto'}
                </p>
              </div>
              {conv.unread > 0 && (
                <span aria-label={`${conv.unread} sin leer`} className="bg-red-500 text-white text-[0.55rem] font-black rounded-full min-w-[20px] h-5 px-1 flex items-center justify-center shrink-0">
                  {conv.unread > 99 ? '99+' : conv.unread}
                </span>
              )}
            </button>
          ))}
        </div>
      </QueryState>
    </div>
  );
}

function Avatar({ name, url, size }: { name: string | null; url: string | null; size: string }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" className={`${size} rounded-full object-cover shrink-0 bg-subtle`} />;
  }
  return (
    <div className={`${size} rounded-full bg-brand-100 flex items-center justify-center text-sm font-bold text-brand-600 shrink-0`}>
      {name?.[0]?.toUpperCase() ?? '😊'}
    </div>
  );
}

/**
 * Conversación abierta.
 *
 * Antes: historial completo cada 5 s + un UPDATE de "leído" cada 5 s,
 * hubiera o no algo sin leer. Ahora la primera carga trae el historial y
 * los refrescos piden solo lo posterior al último mensaje (gt created_at).
 * El "leído" se marca solo si hay algo sin leer.
 */
function ChatThread({
  businessId,
  userId,
  userName,
  unread,
  onBack,
}: {
  businessId: string;
  userId: string;
  userName: string;
  unread: number;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');
  const [sendError, setSendError] = useState('');
  const [messages, setMessages] = useState<Msg[]>([]);
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const firstScrollDone = useRef(false);
  // El último created_at que tenemos: el refresco pide solo lo que vino después.
  const lastAtRef = useRef<string | null>(null);

  const mergeMessages = (incoming: Msg[]) => {
    if (!incoming.length) return;
    setMessages(prev => {
      const seen = new Set(prev.map(m => m.id));
      const next = [...prev, ...incoming.filter(m => !seen.has(m.id))]
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      lastAtRef.current = next.at(-1)?.created_at ?? lastAtRef.current;
      return next;
    });
  };

  const thread = useQuery({
    queryKey: ['biz_chat', businessId, userId],
    queryFn: async () => {
      let q = supabase.from('business_messages')
        .select('id, user_id, sender_role, message, image_url, created_at, is_read')
        .eq('business_id', businessId).eq('user_id', userId);
      if (lastAtRef.current) {
        q = q.gt('created_at', lastAtRef.current).order('created_at', { ascending: true }).limit(200);
        const rows = (await sb(q)) ?? [];
        return rows as Msg[];
      }
      // Primera carga: los 200 más recientes, dados vuelta.
      const rows = (await sb(q.order('created_at', { ascending: false }).limit(200))) ?? [];
      return (rows as Msg[]).reverse();
    },
    refetchInterval: 8_000,
    refetchIntervalInBackground: false,
    // Cada respuesta es un "delta", no el estado completo: que no se reuse
    // entre aperturas del chat.
    gcTime: 0,
  });

  useEffect(() => {
    if (thread.data) mergeMessages(thread.data);
  }, [thread.data]);

  // Marcar leído: solo si hay algo sin leer, y una vez por tanda.
  // Hasta dónde leyó el cliente los mensajes del negocio (el visto).
  const { data: vistoHasta } = useVistoHasta({ businessId, userId, autor: 'business' });
  const ultimoMio = messages.filter(m => m.sender_role === 'business').at(-1)?.id;
  const [fotoAbierta, setFotoAbierta] = useState<string | null>(null);

  const hasUnreadFromUser = unread > 0 || messages.some(m => m.sender_role === 'user' && !m.is_read);
  const lastUserMsgId = [...messages].reverse().find(m => m.sender_role === 'user')?.id;
  useEffect(() => {
    if (!hasUnreadFromUser) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase.rpc('business_mark_read', { p_business_id: businessId, p_user_id: userId });
      if (cancelled || error) return;
      setMessages(prev => prev.map(m => (m.sender_role === 'user' ? { ...m, is_read: true } : m)));
      if ((data as number) > 0) {
        void queryClient.invalidateQueries({ queryKey: ['biz_inbox', businessId] });
        void queryClient.invalidateQueries({ queryKey: ['business_stats', businessId] });
      }
    })();
    return () => { cancelled = true; };
    // lastUserMsgId: cuando entra un mensaje nuevo del cliente, se vuelve a marcar.
  }, [hasUnreadFromUser, lastUserMsgId, businessId, userId, queryClient]);

  // Al abrir, al fondo sin animación. Después, solo si ya estabas abajo: si
  // subiste a releer algo viejo, el refresco no te tira al fondo.
  useLayoutEffect(() => {
    const el = scrollBoxRef.current;
    if (!el || !messages.length) return;
    if (!firstScrollDone.current) {
      el.scrollTop = el.scrollHeight;
      firstScrollDone.current = true;
      return;
    }
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance < 150) chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = useMutation({
    mutationFn: async (text: string) => {
      const mod = moderateContent(text);
      if (!mod.ok) throw new Error(mod.reason);
      const row = await sb(supabase.from('business_messages').insert({
        business_id: businessId,
        user_id: userId,
        sender_role: 'business',
        message: text,
      }).select('id, user_id, sender_role, message, image_url, created_at, is_read').single());
      if (!row) throw new Error('No se pudo enviar el mensaje');
      return row as Msg;
    },
    onMutate: () => setSendError(''),
    onSuccess: (row) => {
      void golpe();
      // Solo se limpia el campo si se guardó: antes se borraba siempre y
      // un error de red se llevaba la respuesta escrita.
      setMessage('');
      mergeMessages([row]);
      requestAnimationFrame(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }));
      void queryClient.invalidateQueries({ queryKey: ['biz_inbox', businessId] });
    },
    onError: (err: any) => {
      void hapticError();
      setSendError(err?.message ?? 'No se pudo enviar. Probá de nuevo.');
    },
  });

  const send = () => {
    const text = message.trim();
    // isPending: Enter + tap (o dos Enter) mandaban la respuesta dos veces.
    if (!text || sendMessage.isPending) return;
    sendMessage.mutate(text);
  };

  return (
    // 100dvh y no 100vh: en iOS 100vh incluye la barra del navegador y el
    // campo de texto quedaba escondido debajo. 60px = barra inferior de la app.
    <div className="max-w-lg mx-auto flex flex-col h-[calc(100dvh-60px)] min-h-0">
      <header className="flex items-center gap-3 px-4 py-3 border-b border-line bg-surface shrink-0">
        <button
          onClick={onBack}
          aria-label="Volver a la bandeja"
          className="-m-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"
        ><ArrowLeft size={20} /></button>
        <Avatar name={userName} url={null} size="w-8 h-8" />
        <h1 className="font-bold text-sm truncate">{userName}</h1>
      </header>

      <div ref={scrollBoxRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 space-y-2">
        {thread.isLoading && !messages.length ? (
          <PageSpinner fullScreen={false} onRetry={() => { void thread.refetch(); }} />
        ) : thread.error && !messages.length ? (
          <QueryState isLoading={false} error={thread.error} onRetry={() => { void thread.refetch(); }} isRetrying={thread.isFetching}>{null}</QueryState>
        ) : !messages.length ? (
          <p className="text-center text-sm text-faint py-10">Todavía no hay mensajes en esta conversación</p>
        ) : (
          messages.map(msg => (
            <Fragment key={msg.id}>
            <div className={`flex ${msg.sender_role === 'business' ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[75%] min-w-0 rounded-2xl text-sm ${msg.image_url ? 'p-1' : 'px-3.5 py-2'} ${
                msg.sender_role === 'business'
                  ? 'bg-accent-500 text-white rounded-br-md'
                  : 'bg-subtle text-ink rounded-bl-md'
              }`}>
                {msg.image_url && (
                  <button type="button" onClick={() => setFotoAbierta(msg.image_url!)} aria-label="Ver foto" className="block">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={msg.image_url} alt="Foto enviada en el chat" loading="lazy" decoding="async"
                      className="rounded-xl max-h-72 w-auto max-w-full object-cover bg-black/5" />
                  </button>
                )}
                {msg.message && <p className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${msg.image_url ? 'px-2.5 pt-1.5' : ''}`}>{msg.message}</p>}
                <p className={`text-[0.65rem] mt-0.5 flex items-center justify-end gap-1 ${msg.image_url ? 'px-2.5 pb-1' : ''} ${msg.sender_role === 'business' ? 'text-accent-100' : 'text-faint'}`}>
                  {new Date(msg.created_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
                  {msg.sender_role === 'business' && (fueVisto(msg.created_at, vistoHasta)
                    ? <CheckCheck size={13} className="text-sky-200" aria-label="Visto" />
                    : <Check size={13} aria-label="Enviado" />)}
                </p>
              </div>
            </div>
            {msg.id === ultimoMio && fueVisto(msg.created_at, vistoHasta) && (
              <p className="text-right text-[0.65rem] text-faint -mt-1 pr-1">Visto</p>
            )}
            </Fragment>
          ))
        )}
        {fotoAbierta && (
          <div role="dialog" aria-modal="true" aria-label="Foto" onClick={() => setFotoAbierta(null)}
            className="fixed inset-0 z-[90] bg-black/90 flex items-center justify-center p-4">
            <button type="button" onClick={() => setFotoAbierta(null)} aria-label="Cerrar"
              className="absolute top-4 right-4 min-w-[44px] min-h-[44px] rounded-full bg-white/15 text-white flex items-center justify-center"
              style={{ marginTop: 'env(safe-area-inset-top)' }}>
              <X size={22} />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={fotoAbierta} alt="Foto enviada en el chat" className="max-h-full max-w-full object-contain rounded-lg" />
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      <div className="border-t border-line bg-surface shrink-0 pb-[env(safe-area-inset-bottom)]">
        {/* Respuestas rápidas */}
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar px-4 pt-2">
          {QUICK_REPLIES.map(q => (
            <button
              key={q}
              type="button"
              onClick={() => { void tap(); setMessage(q); setSendError(''); }}
              className="shrink-0 min-h-[36px] px-3 rounded-full border border-line-strong bg-canvas text-xs text-ink-soft active:scale-95 transition"
            >
              {q}
            </button>
          ))}
        </div>

        {sendError && (
          <p role="alert" className="mx-4 mt-2 text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-lg px-3 py-1.5 break-words">⚠️ {sendError}</p>
        )}

        <div className="flex items-center gap-1 px-4 py-3">
          <EmojiPicker onPick={e => setMessage(m => m + e)} />
          <input
            type="text" value={message} onChange={e => setMessage(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Escribí tu respuesta..."
            aria-label="Respuesta"
            maxLength={1000}
            className="flex-1 min-w-0 px-4 py-2.5 rounded-xl border border-line-strong bg-surface text-sm focus:border-accent-400 outline-none"
          />
          <button onClick={send} disabled={!message.trim() || sendMessage.isPending}
            aria-label="Enviar"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-accent-500 text-white rounded-xl disabled:opacity-40 active:scale-95 transition">
            <Send size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

export default function NegocioMensajesPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <NegocioMensajesInner />
    </Suspense>
  );
}
