'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Check, ChefHat, MessageCircle, PackageCheck, RotateCcw, ShoppingBag, Utensils } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { sbList } from '@/lib/sb';
import { useMyBusiness } from '@/lib/business';
import { formatMoney } from '@/lib/money';
import { exito, error as hapticError, golpe } from '@/lib/haptics';
import { SkeletonLista } from '@/components/shared/Skeleton';
import { Banner, BusinessGate, ConfirmSheet, PageHeader, errMsg, haceCuanto, invokeFn } from '@/components/business/kit';

/**
 * Cola de pedidos en vivo.
 *
 * Es la pantalla que queda abierta en el mostrador. Tiene que avisar sola
 * cuando entra un pedido pago (sonido, vibración y el título de la pestaña)
 * y dejar avanzar cada pedido con UN toque: Aceptar → Listo → Entregado.
 *
 * Los pedidos llegan por Realtime (orders está en la publicación desde 024)
 * y, por si el socket se cae —pasa seguido en el WebView con la pantalla
 * apagada—, también se consulta cada 20 s. Lo que llegue primero gana.
 */

type OrderStatus = 'pending_payment' | 'paid' | 'accepted' | 'ready' | 'delivered' | 'cancelled' | 'refunded' | 'expired';

interface OrderItem { id: string; name: string; qty: number; unit_price: number; line_total: number }

interface Order {
  id: string;
  code: string;
  business_id: string;
  user_id: string;
  status: OrderStatus;
  fulfillment: 'pickup' | 'dine_in';
  total: number;
  commission_amount: number;
  notes: string | null;
  paid_at: string | null;
  ready_at: string | null;
  created_at: string;
  updated_at: string;
  items: OrderItem[] | null;
  customer: { full_name: string | null; avatar_url: string | null } | null;
}

interface Sales { orders: number; gross: number; commission: number; net: number; avg_ticket: number; customers: number }

type Tab = 'paid' | 'accepted' | 'ready' | 'history';

const TABS: { id: Tab; label: string }[] = [
  { id: 'paid', label: 'Nuevos' },
  { id: 'accepted', label: 'En preparación' },
  { id: 'ready', label: 'Listos' },
  { id: 'history', label: 'Historial' },
];

// Siguiente paso de cada estado: es lo que permite update_order_status (024).
const NEXT: Partial<Record<OrderStatus, { to: OrderStatus; label: string; Icon: typeof Check; cls: string }>> = {
  paid: { to: 'accepted', label: 'Aceptar', Icon: Check, cls: 'bg-brand-500 shadow-brand-500/30' },
  accepted: { to: 'ready', label: 'Está listo', Icon: ChefHat, cls: 'bg-accent-500 shadow-accent-500/30' },
  ready: { to: 'delivered', label: 'Entregado', Icon: PackageCheck, cls: 'bg-green-600 shadow-green-600/30' },
};

const SELECT = '*, items:order_items(id, name, qty, unit_price, line_total), customer:profiles!user_id(full_name, avatar_url)';

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export default function PedidosPage() {
  const queryClient = useQueryClient();
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const bid = business?.id;
  const [tab, setTab] = useState<Tab>('paid');
  const [actionError, setActionError] = useState('');
  const [toRefund, setToRefund] = useState<Order | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [, setTick] = useState(0);

  const activeKey = useMemo(() => ['orders', 'active', bid] as const, [bid]);
  const historyKey = useMemo(() => ['orders', 'history', bid] as const, [bid]);

  // Solo lo que el negocio tiene que atender. 'pending_payment' y 'expired'
  // son carritos que nunca se pagaron: mostrarlos llenaba la cola de ruido.
  const activeQ = useQuery({
    queryKey: activeKey,
    queryFn: () =>
      sbList<Order>(
        supabase.from('orders').select(SELECT).eq('business_id', bid!)
          .in('status', ['paid', 'accepted', 'ready'])
          .order('paid_at', { ascending: true, nullsFirst: false }),
      ),
    enabled: !!bid,
    refetchInterval: 20_000,
  });

  const historyQ = useQuery({
    queryKey: historyKey,
    queryFn: () =>
      sbList<Order>(
        supabase.from('orders').select(SELECT).eq('business_id', bid!)
          .in('status', ['delivered', 'refunded'])
          .order('updated_at', { ascending: false }).limit(40),
      ),
    enabled: !!bid && tab === 'history',
  });

  const salesQ = useQuery({
    queryKey: ['business_sales', 'today', bid],
    queryFn: async () => {
      const from = startOfToday();
      const to = new Date(from.getTime() + 86_400_000);
      const { data, error: e } = await supabase.rpc('business_sales', {
        p_business_id: bid!, p_from: from.toISOString(), p_to: to.toISOString(),
      });
      if (e) throw e;
      return data as Sales;
    },
    enabled: !!bid,
    refetchInterval: 60_000,
  });

  const refreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
    void queryClient.invalidateQueries({ queryKey: ['business_sales', 'today', bid] });
  }, [queryClient, bid]);

  // Realtime. El canal se saca al salir: si quedaba colgado, cada visita a
  // la pantalla sumaba otro y los avisos llegaban duplicados.
  useEffect(() => {
    if (!bid) return;
    const channel = supabase
      .channel(`orders-${bid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `business_id=eq.${bid}` }, () => refreshAll())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [bid, refreshAll]);

  // "hace 3 min" tiene que avanzar solo aunque no llegue nada.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const active = useMemo(() => activeQ.data ?? [], [activeQ.data]);
  const byStatus = useMemo(() => ({
    paid: active.filter((o) => o.status === 'paid'),
    accepted: active.filter((o) => o.status === 'accepted'),
    ready: active.filter((o) => o.status === 'ready'),
  }), [active]);

  useNewOrderAlert(byStatus.paid, soundOn, activeQ.isSuccess);

  const advance = useMutation({
    mutationFn: async ({ order, to }: { order: Order; to: OrderStatus }) => {
      const { error: e } = await supabase.rpc('update_order_status', { p_order_id: order.id, p_status: to });
      if (e) throw e;
    },
    // Optimista: la tarjeta salta a la pestaña siguiente en el acto. Con el
    // local lleno nadie espera a ver si el toque "agarró".
    onMutate: async ({ order, to }) => {
      void golpe();
      setActionError('');
      await queryClient.cancelQueries({ queryKey: activeKey });
      const prev = queryClient.getQueryData<Order[]>(activeKey);
      queryClient.setQueryData<Order[]>(activeKey, (old) =>
        (old ?? []).flatMap((o) => (o.id !== order.id ? [o] : to === 'delivered' ? [] : [{ ...o, status: to }])));
      return { prev };
    },
    onSuccess: (_d, { to }) => { if (to === 'delivered') void exito(); },
    onError: (e, _v, ctx) => {
      void hapticError();
      if (ctx?.prev) queryClient.setQueryData(activeKey, ctx.prev);
      setActionError(errMsg(e, 'No se pudo actualizar el pedido'));
    },
    onSettled: refreshAll,
  });

  const refund = useMutation({
    mutationFn: async (order: Order) => {
      await invokeFn<{ ok: boolean }>('checkout', { action: 'refund_order', order_id: order.id });
    },
    onSuccess: () => { void exito(); setToRefund(null); },
    onError: (e) => { void hapticError(); setActionError(errMsg(e, 'No se pudo devolver el dinero')); setToRefund(null); },
    onSettled: refreshAll,
  });

  const list = tab === 'history' ? historyQ.data ?? [] : byStatus[tab];
  const listLoading = tab === 'history' ? historyQ.isLoading : activeQ.isLoading;
  const listError = tab === 'history' ? historyQ.error : activeQ.error;

  return (
    <div className="max-w-lg mx-auto pb-[calc(5rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader
        title="Pedidos"
        subtitle="Se actualiza solo"
        right={
          <button
            type="button"
            onClick={() => setSoundOn((s) => !s)}
            aria-label={soundOn ? 'Silenciar aviso de pedidos nuevos' : 'Activar sonido de pedidos nuevos'}
            aria-pressed={soundOn}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-muted active:bg-subtle"
          >
            {soundOn ? <Bell size={20} /> : <BellOff size={20} />}
          </button>
        }
      />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
        skeleton={<div className="px-4"><SkeletonLista cuantos={3} /></div>}
      >
        {/* Resumen del día */}
        <div className="px-4 grid grid-cols-2 gap-2 mb-3">
          <div className="rounded-2xl border border-line bg-surface p-3 shadow-sm">
            <p className="text-[0.65rem] font-bold uppercase text-faint">Pedidos hoy</p>
            {salesQ.isLoading ? <div className="skeleton h-7 w-10 mt-1" /> : (
              <p className="font-display font-bold text-2xl text-ink">{salesQ.data?.orders ?? 0}</p>
            )}
          </div>
          <div className="rounded-2xl border border-line bg-surface p-3 shadow-sm">
            <p className="text-[0.65rem] font-bold uppercase text-faint">Te quedan hoy</p>
            {salesQ.isLoading ? <div className="skeleton h-7 w-24 mt-1" /> : (
              <p className="font-display font-bold text-2xl text-green-600 dark:text-green-400 truncate">{formatMoney(Number(salesQ.data?.net ?? 0))}</p>
            )}
          </div>
        </div>

        {/* Pestañas */}
        <div className="sticky top-[calc(env(safe-area-inset-top,0px)+4rem)] z-10 bg-canvas/95 backdrop-blur px-4 pb-2">
          <div role="tablist" className="flex gap-1.5 overflow-x-auto">
            {TABS.map((t) => {
              const n = t.id === 'history' ? null : byStatus[t.id].length;
              const on = tab === t.id;
              return (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={on}
                  onClick={() => setTab(t.id)}
                  className={`shrink-0 min-h-[44px] px-3.5 rounded-full text-sm font-semibold flex items-center gap-1.5 transition ${
                    on ? 'bg-ink text-canvas' : 'bg-surface border border-line text-muted'
                  }`}
                >
                  {t.label}
                  {!!n && (
                    <span className={`min-w-[20px] h-5 px-1.5 rounded-full text-[0.7rem] font-bold flex items-center justify-center ${
                      t.id === 'paid' ? 'bg-brand-500 text-white' : on ? 'bg-canvas/20' : 'bg-subtle'
                    }`}>{n}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-4 space-y-3 pt-1">
          {actionError && <Banner tone="error" onClose={() => setActionError('')}>{actionError}</Banner>}

          {listLoading ? (
            <SkeletonLista cuantos={3} />
          ) : listError ? (
            <Banner tone="error" title="No pudimos cargar los pedidos">
              <button onClick={refreshAll} className="underline font-semibold min-h-[44px]">Reintentar</button>
            </Banner>
          ) : list.length === 0 ? (
            <EmptyTab tab={tab} />
          ) : (
            list.map((o) => (
              <OrderCard
                key={o.id}
                order={o}
                busy={advance.isPending && advance.variables?.order.id === o.id}
                onAdvance={(to) => advance.mutate({ order: o, to })}
                onRefund={() => setToRefund(o)}
              />
            ))
          )}
        </div>
      </BusinessGate>

      <ConfirmSheet
        open={!!toRefund}
        title={`¿Devolver el dinero del pedido #${toRefund?.code ?? ''}?`}
        confirmLabel={`Devolver ${toRefund ? formatMoney(Number(toRefund.total)) : ''}`}
        danger
        busy={refund.isPending}
        onCancel={() => setToRefund(null)}
        onConfirm={() => { if (toRefund) refund.mutate(toRefund); }}
      >
        <p>Mercado Pago le devuelve el total al cliente, al mismo medio con el que pagó. La comisión de Pintó también se devuelve.</p>
        <p className="font-semibold">No se puede deshacer.</p>
        <p className="text-muted">Usalo si no podés preparar el pedido o si el cliente no lo va a retirar.</p>
      </ConfirmSheet>
    </div>
  );
}

function EmptyTab({ tab }: { tab: Tab }) {
  const t = {
    paid: { icon: '🛎️', title: 'Sin pedidos nuevos', text: 'Cuando alguien pague desde tu página, aparece acá con un sonido. Dejá esta pantalla abierta en el mostrador.' },
    accepted: { icon: '👩‍🍳', title: 'Nada en preparación', text: 'Al aceptar un pedido pasa acá mientras lo preparás.' },
    ready: { icon: '✅', title: 'Nada esperando retiro', text: 'Cuando marcás un pedido como listo, al cliente le llega un aviso para que pase a buscarlo.' },
    history: { icon: '🗂️', title: 'Todavía no hay historial', text: 'Los pedidos entregados y devueltos quedan guardados acá.' },
  }[tab];
  return (
    <div className="text-center py-12 px-6">
      <p className="text-5xl mb-3">{t.icon}</p>
      <p className="font-display font-bold text-ink">{t.title}</p>
      <p className="text-sm text-muted mt-1">{t.text}</p>
      {tab === 'paid' && (
        <p className="text-xs text-faint mt-4">
          ¿No te llegan pedidos? Revisá que tengas <Link href="/negocio/cobros/" className="underline font-semibold">Mercado Pago conectado</Link> y productos en tu <Link href="/negocio/catalogo/" className="underline font-semibold">catálogo</Link>.
        </p>
      )}
    </div>
  );
}

function OrderCard({
  order: o,
  busy,
  onAdvance,
  onRefund,
}: {
  order: Order;
  busy: boolean;
  onAdvance: (to: OrderStatus) => void;
  onRefund: () => void;
}) {
  const next = NEXT[o.status];
  const name = o.customer?.full_name?.trim() || 'Cliente';
  const canRefund = o.status === 'paid' || o.status === 'accepted' || o.status === 'ready';
  const isNew = o.status === 'paid';

  return (
    <article className={`rounded-3xl border bg-surface shadow-sm overflow-hidden ${isNew ? 'border-brand-300 ring-2 ring-brand-500/20' : 'border-line'}`}>
      <div className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-display font-black text-3xl tracking-wider text-ink leading-none">#{o.code}</p>
            <p className="text-sm font-semibold text-ink-soft mt-1.5 truncate">{name}</p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-bold text-ink">{formatMoney(Number(o.total))}</p>
            <p className="text-xs text-faint">{haceCuanto(o.paid_at ?? o.created_at)}</p>
          </div>
        </div>

        <span className="inline-flex items-center gap-1.5 mt-2 text-xs font-semibold px-2.5 py-1 rounded-full bg-subtle text-ink-soft">
          {o.fulfillment === 'dine_in' ? <><Utensils size={12} /> Para comer acá</> : <><ShoppingBag size={12} /> Para retirar</>}
        </span>
        {o.status === 'delivered' && <StatusPill cls="bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300">Entregado</StatusPill>}
        {o.status === 'refunded' && <StatusPill cls="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300">Devuelto</StatusPill>}

        <ul className="mt-3 space-y-1">
          {(o.items ?? []).map((it) => (
            <li key={it.id} className="flex items-baseline gap-2 text-sm">
              <span className="font-bold text-brand-600 w-7 shrink-0">{it.qty}×</span>
              <span className="flex-1 text-ink">{it.name}</span>
            </li>
          ))}
        </ul>

        {o.notes && (
          <p className="mt-3 text-sm rounded-xl bg-yellow-50 dark:bg-yellow-500/15 text-yellow-900 dark:text-yellow-100 px-3 py-2 break-words">
            📝 {o.notes}
          </p>
        )}
      </div>

      {(next || canRefund) && (
        <div className="px-4 pb-4 space-y-2">
          {next && (
            <button
              type="button"
              onClick={() => onAdvance(next.to)}
              disabled={busy}
              className={`w-full min-h-[56px] rounded-2xl text-white font-bold text-base flex items-center justify-center gap-2 shadow-md active:scale-[0.98] transition disabled:opacity-60 ${next.cls}`}
            >
              <next.Icon size={20} /> {next.label}
            </button>
          )}
          <div className="flex gap-2">
            <Link
              href={`/negocio/mensajes/?user=${o.user_id}`}
              className="flex-1 min-h-[44px] rounded-xl border border-line-strong flex items-center justify-center gap-1.5 text-sm font-semibold text-ink-soft"
            >
              <MessageCircle size={16} /> Chatear
            </Link>
            {canRefund && (
              <button
                type="button"
                onClick={onRefund}
                className="flex-1 min-h-[44px] rounded-xl border border-line-strong flex items-center justify-center gap-1.5 text-sm font-semibold text-red-500"
              >
                <RotateCcw size={16} /> Devolver dinero
              </button>
            )}
          </div>
        </div>
      )}
      {!next && !canRefund && (
        <div className="px-4 pb-4">
          <Link
            href={`/negocio/mensajes/?user=${o.user_id}`}
            className="w-full min-h-[44px] rounded-xl border border-line-strong flex items-center justify-center gap-1.5 text-sm font-semibold text-ink-soft"
          >
            <MessageCircle size={16} /> Chatear con {name}
          </Link>
        </div>
      )}
    </article>
  );
}

function StatusPill({ cls, children }: { cls: string; children: ReactNode }) {
  return <span className={`inline-flex ml-1.5 mt-2 text-xs font-bold px-2.5 py-1 rounded-full ${cls}`}>{children}</span>;
}

// ------------------------------------------------------------
// Aviso de pedido nuevo
// ------------------------------------------------------------

/**
 * Suena, vibra y pone el contador en el título cuando aparece un pedido
 * pago que no estaba antes.
 *
 * La primera carga no avisa: abrir la pantalla con tres pedidos esperando
 * no es "llegó uno nuevo". El navegador solo deja reproducir audio después
 * de un toque del usuario, así que el contexto de audio se crea con el
 * primer toque en la pantalla; antes de eso solo vibra y cambia el título.
 */
function useNewOrderAlert(paid: Order[], soundOn: boolean, loaded: boolean) {
  const known = useRef<Set<string> | null>(null);
  const audio = useRef<AudioContext | null>(null);

  useEffect(() => {
    const unlock = () => {
      if (audio.current) return;
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) audio.current = new Ctx();
      } catch { /* sin audio: queda la vibración y el título */ }
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      void audio.current?.close().catch(() => {});
      audio.current = null;
    };
  }, []);

  useEffect(() => {
    // Hasta que llega la primera respuesta la lista está vacía: si se
    // tomaba eso como punto de partida, todo lo que ya esperaba "sonaba".
    if (!loaded) return;
    const ids = new Set(paid.map((o) => o.id));
    if (known.current === null) {
      known.current = ids;
      return;
    }
    const nuevos = paid.filter((o) => !known.current!.has(o.id));
    known.current = ids;
    if (!nuevos.length) return;

    try { navigator.vibrate?.([200, 100, 200]); } catch { /* sin vibración */ }
    if (soundOn && audio.current) chime(audio.current);
  }, [paid, soundOn, loaded]);

  // Contador en el título: si la pestaña está atrás de otra, se ve igual.
  useEffect(() => {
    const base = 'Pedidos · Pintó';
    document.title = paid.length ? `(${paid.length}) Nuevos pedidos · Pintó` : base;
    return () => { document.title = 'Pintó'; };
  }, [paid.length]);
}

/** "Ding-dong" de dos notas con WebAudio: sin archivo de sonido que bajar. */
function chime(ctx: AudioContext) {
  try {
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    [880, 1320].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = now + i * 0.22;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.55);
    });
  } catch { /* el sonido es un extra */ }
}
