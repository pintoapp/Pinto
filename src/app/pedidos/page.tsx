'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronDown, Loader2, MessageCircle, RotateCcw, ShoppingBag } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { formatMoney } from '@/lib/money';
import { rutaLogin, vaciarCarrito } from '@/lib/cart';
import { tap, exito, error as hapticError } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { SkeletonLista } from '@/components/shared/Skeleton';
import { PullToRefresh } from '@/components/shared/PullToRefresh';
import { BottomSheet } from '@/components/social/BottomSheet';
import { LogoNegocio, haceCuanto } from '@/components/social/PostCard';

/**
 * Mis pedidos.
 *
 * Acá vuelve Mercado Pago después de pagar (/pedidos?id=<pedido>). El
 * webhook que marca el pedido como pagado puede llegar unos segundos DESPUÉS
 * que el usuario, así que si todavía figura "pendiente de pago" se consulta
 * cada 4 s durante un minuto en vez de asustar con "no pagaste".
 *
 * Los pedidos en curso se refrescan cada 15 s, y solo con la pestaña a la
 * vista (react-query no sondea en segundo plano): no tiene sentido gastar
 * batería y datos para una pantalla que nadie mira.
 */

type OrderStatus = 'pending_payment' | 'paid' | 'accepted' | 'ready' | 'delivered' | 'cancelled' | 'refunded' | 'expired';

type Order = {
  id: string;
  code: string;
  business_id: string;
  status: OrderStatus;
  fulfillment: 'pickup' | 'dine_in';
  subtotal: number;
  total: number;
  notes: string | null;
  created_at: string;
  paid_at: string | null;
  ready_at: string | null;
  business: { name: string; logo_url: string | null } | null;
  items: { name: string; unit_price: number; qty: number; line_total: number }[];
};

const SELECT = 'id, code, business_id, status, fulfillment, subtotal, total, notes, created_at, paid_at, ready_at, '
  + 'business:businesses(name, logo_url), items:order_items(name, unit_price, qty, line_total)';
const POR_PAGINA = 20;
const SONDEO_PAGO_MS = 4_000;
const TOPE_SONDEO_PAGO_MS = 60_000;
const SONDEO_ACTIVOS_MS = 15_000;

const EN_CURSO = new Set<OrderStatus>(['paid', 'accepted', 'ready']);
const PAGADO = new Set<OrderStatus>(['paid', 'accepted', 'ready', 'delivered']);

const CHIP: Record<OrderStatus, { label: string; cls: string }> = {
  pending_payment: { label: 'Esperando el pago', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
  paid: { label: 'Pagado', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300' },
  accepted: { label: 'Preparando', cls: 'bg-accent-100 text-accent-700 dark:bg-accent-500/15 dark:text-accent-300' },
  ready: { label: 'Listo', cls: 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300' },
  delivered: { label: 'Entregado', cls: 'bg-subtle text-muted' },
  cancelled: { label: 'Cancelado', cls: 'bg-subtle text-faint' },
  refunded: { label: 'Reintegrado', cls: 'bg-subtle text-muted' },
  expired: { label: 'Vencido', cls: 'bg-subtle text-faint' },
};

function PedidosInner() {
  const { user, loading: authLoading } = useAuth();
  const params = useSearchParams();
  const destacadoId = params.get('id');
  const router = useRouter();
  const qc = useQueryClient();

  // ── Lista ──
  const lista = useInfiniteQuery({
    queryKey: ['my_orders', user?.id],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      let q = supabase.from('orders').select(SELECT)
        .eq('user_id', user!.id)
        .order('created_at', { ascending: false })
        .limit(POR_PAGINA);
      if (pageParam) q = q.lt('created_at', pageParam);
      return ((await sb(q)) ?? []) as unknown as Order[];
    },
    getNextPageParam: last => (last.length < POR_PAGINA ? undefined : last[last.length - 1].created_at),
    enabled: !!user,
    refetchInterval: q => {
      const hayActivos = q.state.data?.pages.some(p => p.some(o => EN_CURSO.has(o.status)));
      return hayActivos ? SONDEO_ACTIVOS_MS : false;
    },
  });
  const pedidos = useMemo(() => lista.data?.pages.flat() ?? [], [lista.data]);

  // ── Pedido destacado (vuelta de Mercado Pago o toque en un aviso) ──
  const inicioSondeo = useRef(Date.now());
  const [sondeoAgotado, setSondeoAgotado] = useState(false);
  useEffect(() => {
    inicioSondeo.current = Date.now();
    setSondeoAgotado(false);
    if (!destacadoId) return;
    const t = setTimeout(() => setSondeoAgotado(true), TOPE_SONDEO_PAGO_MS);
    return () => clearTimeout(t);
  }, [destacadoId]);

  const destacado = useQuery({
    queryKey: ['order', destacadoId, user?.id],
    queryFn: async () => (await sb(supabase.from('orders').select(SELECT)
      .eq('id', destacadoId!).maybeSingle())) as unknown as Order | null,
    enabled: !!user && !!destacadoId,
    refetchInterval: q => {
      const o = q.state.data;
      if (!o) return false;
      if (o.status === 'pending_payment') {
        return Date.now() - inicioSondeo.current < TOPE_SONDEO_PAGO_MS ? SONDEO_PAGO_MS : false;
      }
      return EN_CURSO.has(o.status) ? SONDEO_ACTIVOS_MS : false;
    },
  });

  // Se confirmó el pago: festejo, carrito vacío (ya está pedido) y la lista
  // al día. Una sola vez por pedido.
  const confirmado = useRef<string | null>(null);
  const estadoPrevio = useRef<OrderStatus | null>(null);
  useEffect(() => {
    const o = destacado.data;
    if (!o) return;
    if (PAGADO.has(o.status) && confirmado.current !== o.id) {
      confirmado.current = o.id;
      vaciarCarrito(o.business_id);
      if (estadoPrevio.current === 'pending_payment') void exito();
      void qc.invalidateQueries({ queryKey: ['my_orders'] });
    }
    estadoPrevio.current = o.status;
  }, [destacado.data, qc]);

  // ── Cancelar ──
  const [aCancelar, setACancelar] = useState<Order | null>(null);
  const [cancelando, setCancelando] = useState(false);
  const [errorCancelar, setErrorCancelar] = useState<string | null>(null);

  const cancelar = async () => {
    if (!aCancelar) return;
    setCancelando(true);
    setErrorCancelar(null);
    const { error } = await supabase.rpc('update_order_status', { p_order_id: aCancelar.id, p_status: 'cancelled' });
    setCancelando(false);
    if (error) {
      void hapticError();
      setErrorCancelar(error.message || 'No se pudo cancelar el pedido');
      return;
    }
    void tap();
    setACancelar(null);
    void qc.invalidateQueries({ queryKey: ['my_orders'] });
    void qc.invalidateQueries({ queryKey: ['order'] });
  };

  const volver = () => {
    if (window.history.length > 1) router.back();
    else router.push('/perfil');
  };

  if (authLoading) return <PageSpinner />;

  if (!user) {
    return (
      <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <ShoppingBag size={48} className="text-faint mb-4" />
        <p className="text-muted mb-3">Entrá a tu cuenta para ver tus pedidos</p>
        <Link
          href={rutaLogin(destacadoId ? `/pedidos/?id=${destacadoId}` : '/pedidos/')}
          className="min-h-[44px] px-6 inline-flex items-center rounded-xl bg-brand-500 text-white font-semibold"
        >
          Iniciar sesión
        </Link>
      </div>
    );
  }

  const otros = pedidos.filter(o => o.id !== destacadoId);
  const enCurso = otros.filter(o => EN_CURSO.has(o.status) || o.status === 'pending_payment');
  const anteriores = otros.filter(o => !EN_CURSO.has(o.status) && o.status !== 'pending_payment');

  return (
    <PullToRefresh onRefresh={() => Promise.all([lista.refetch(), destacadoId ? destacado.refetch() : null])}>
      <div className="max-w-lg mx-auto pb-8">
        <header className="flex items-center gap-3 px-4 pt-6 pb-3">
          <button onClick={volver} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint">
            <ArrowLeft size={20} />
          </button>
          <div>
            <h1 className="text-xl font-display font-bold text-ink">🛍️ Mis pedidos</h1>
            <p className="text-sm text-faint">Lo que pediste y pagaste en Pintó</p>
          </div>
        </header>

        <div className="px-4 space-y-3">
          {destacadoId && (
            destacado.isLoading ? (
              <div className="skeleton h-56 rounded-2xl" />
            ) : destacado.data ? (
              <PedidoGrande
                o={destacado.data}
                confirmando={destacado.data.status === 'pending_payment' && !sondeoAgotado}
                sondeoAgotado={sondeoAgotado}
                onCancelar={() => { setErrorCancelar(null); setACancelar(destacado.data!); }}
              />
            ) : destacado.error ? (
              <QueryState isLoading={false} error={destacado.error} onRetry={() => void destacado.refetch()}>{null}</QueryState>
            ) : (
              <p className="text-sm text-muted bg-subtle rounded-xl p-3">No encontramos ese pedido. Mirá la lista de abajo.</p>
            )
          )}

          <QueryState
            isLoading={lista.isLoading}
            error={lista.error}
            onRetry={() => void lista.refetch()}
            isRetrying={lista.isFetching}
            isEmpty={!pedidos.length && !destacadoId}
            skeleton={<SkeletonLista cuantos={3} variante="fila" />}
            emptyIcon="🛍️"
            emptyTitle="Todavía no hiciste pedidos"
            emptyText="Entrá a un negocio, armá tu pedido desde la carta y pagalo con Mercado Pago. Te avisamos cuando esté listo."
          >
            {enCurso.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold text-muted pt-2">En curso</h2>
                {enCurso.map(o => (
                  <PedidoGrande key={o.id} o={o} onCancelar={() => { setErrorCancelar(null); setACancelar(o); }} />
                ))}
              </section>
            )}

            {anteriores.length > 0 && (
              <section className="space-y-2">
                <h2 className="text-sm font-semibold text-muted pt-3">Anteriores</h2>
                {anteriores.map(o => <PedidoFila key={o.id} o={o} />)}
              </section>
            )}

            {lista.hasNextPage && (
              <button
                onClick={() => void lista.fetchNextPage()}
                disabled={lista.isFetchingNextPage}
                className="w-full min-h-[44px] mt-2 text-sm font-medium text-muted bg-surface border border-line rounded-xl disabled:opacity-50"
              >
                {lista.isFetchingNextPage ? 'Cargando…' : 'Ver más'}
              </button>
            )}
          </QueryState>

          {pedidos.length === 0 && !lista.isLoading && !lista.error && !destacadoId ? (
            <div className="text-center">
              <Link href="/explorar" className="inline-flex items-center min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
                Explorar negocios
              </Link>
            </div>
          ) : null}
        </div>

        <BottomSheet
          open={!!aCancelar}
          onClose={() => { if (!cancelando) setACancelar(null); }}
          title={aCancelar ? `¿Cancelar el pedido #${aCancelar.code}?` : ''}
          footer={
            <div className="space-y-2">
              {errorCancelar && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{errorCancelar}</p>}
              <button
                onClick={() => void cancelar()}
                disabled={cancelando}
                className="w-full min-h-[48px] rounded-xl bg-red-500 text-white font-semibold disabled:opacity-60"
              >
                {cancelando ? 'Cancelando…' : 'Sí, cancelar'}
              </button>
              <button onClick={() => setACancelar(null)} disabled={cancelando} className="w-full min-h-[44px] text-sm font-medium text-muted">
                No, dejarlo
              </button>
            </div>
          }
        >
          <p className="text-sm text-muted">
            Todavía no está pagado, así que no se te cobra nada. Si en realidad ya pagaste, no lo canceles: Mercado Pago
            puede tardar unos minutos en avisarnos.
          </p>
        </BottomSheet>
      </div>
    </PullToRefresh>
  );
}

// ─── Tarjetas ───

function PedidoGrande({
  o, confirmando = false, sondeoAgotado = false, onCancelar,
}: {
  o: Order;
  confirmando?: boolean;
  sondeoAgotado?: boolean;
  onCancelar: () => void;
}) {
  const pendiente = o.status === 'pending_payment';
  const activo = EN_CURSO.has(o.status) || o.status === 'delivered';

  return (
    <article className="bg-surface border border-line rounded-2xl shadow-sm overflow-hidden animate-fade-in">
      <div className="flex items-center gap-3 p-4 pb-3">
        <Link href={`/local?id=${o.business_id}`} className="flex items-center gap-3 flex-1 min-w-0">
          <LogoNegocio url={o.business?.logo_url} nombre={o.business?.name ?? 'Negocio'} size={40} />
          <div className="min-w-0">
            <p className="font-semibold text-ink truncate">{o.business?.name ?? 'Negocio'}</p>
            <p className="text-xs text-faint">{haceCuanto(o.created_at)} · {o.fulfillment === 'dine_in' ? 'Para comer ahí' : 'Para retirar'}</p>
          </div>
        </Link>
        <Chip s={o.status} />
      </div>

      {pendiente ? (
        <div className="px-4 pb-4">
          {confirmando ? (
            <div className="flex items-center gap-3 rounded-xl bg-subtle p-3" role="status">
              <Loader2 size={20} className="animate-spin text-brand-500 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-ink">Confirmando tu pago…</p>
                <p className="text-xs text-muted">Mercado Pago nos avisa en unos segundos.</p>
              </div>
            </div>
          ) : (
            <p className="rounded-xl bg-subtle p-3 text-sm text-muted">
              {sondeoAgotado
                ? 'Si ya pagaste, te avisamos apenas Mercado Pago lo confirme. Si no, podés cancelarlo: vence solo en una hora.'
                : 'No terminaste de pagar este pedido. Si no lo vas a usar, cancelalo; vence solo en una hora.'}
            </p>
          )}
          <button onClick={onCancelar} className="mt-2 w-full min-h-[44px] text-sm font-medium text-red-500">
            Cancelar pedido
          </button>
        </div>
      ) : (
        <>
          {activo && (
            <div className="px-4 pb-1 text-center">
              <p className="text-xs text-muted">{o.status === 'ready' ? '¡Está listo! Mostrá este código' : 'Tu código de retiro'}</p>
              <p className="font-display font-black text-5xl tracking-[0.2em] text-ink mt-1" aria-label={`Código ${o.code.split('').join(' ')}`}>
                #{o.code}
              </p>
            </div>
          )}
          {activo && <Tracker o={o} />}
        </>
      )}

      <Detalle o={o} />

      {EN_CURSO.has(o.status) && (
        <Link
          href={`/mensajes?id=${o.business_id}`}
          className="flex items-center justify-center gap-1.5 min-h-[44px] border-t border-line text-sm font-medium text-brand-500"
        >
          <MessageCircle size={15} /> Escribirle al local
        </Link>
      )}
    </article>
  );
}

function Tracker({ o }: { o: Order }) {
  const pasos: { s: OrderStatus; label: string }[] = [
    { s: 'paid', label: 'Pagado' },
    { s: 'accepted', label: 'Preparando' },
    { s: 'ready', label: o.fulfillment === 'dine_in' ? 'Listo' : 'Listo para retirar' },
    { s: 'delivered', label: 'Entregado' },
  ];
  const actual = pasos.findIndex(p => p.s === o.status);

  return (
    <ol className="flex items-start px-3 py-4" aria-label="Estado del pedido">
      {pasos.map((p, i) => {
        const hecho = i < actual || o.status === 'delivered';
        const ahora = i === actual && o.status !== 'delivered';
        return (
          <li key={p.s} className="flex-1 flex flex-col items-center relative" aria-current={ahora ? 'step' : undefined}>
            {i > 0 && (
              <span
                className={`absolute top-3.5 right-1/2 w-full h-0.5 -z-0 transition-colors duration-500 ${i <= actual ? 'bg-brand-500' : 'bg-line-strong'}`}
                aria-hidden
              />
            )}
            <span
              className={`relative z-10 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-500 ${
                hecho ? 'bg-brand-500 text-white'
                  : ahora ? 'bg-brand-500 text-white ring-4 ring-brand-500/25 scale-110'
                  : 'bg-subtle text-faint border border-line-strong'
              }`}
            >
              {hecho ? <Check size={15} strokeWidth={3} /> : i + 1}
            </span>
            <span className={`mt-1.5 text-[0.68rem] text-center leading-tight px-0.5 ${ahora ? 'font-bold text-ink' : hecho ? 'text-ink-soft' : 'text-faint'}`}>
              {p.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Detalle({ o }: { o: Order }) {
  return (
    <div className="px-4 pb-4 border-t border-line pt-3">
      <ul className="space-y-1">
        {o.items.map((it, i) => (
          <li key={i} className="flex justify-between gap-2 text-sm">
            <span className="text-ink-soft"><span className="font-semibold text-ink">{it.qty}×</span> {it.name}</span>
            <span className="text-muted shrink-0">{formatMoney(Number(it.line_total))}</span>
          </li>
        ))}
      </ul>
      {o.notes && <p className="text-xs text-muted mt-2 italic">“{o.notes}”</p>}
      <div className="flex justify-between mt-2 pt-2 border-t border-dashed border-line font-semibold text-ink">
        <span>Total</span>
        <span>{formatMoney(Number(o.total))}</span>
      </div>
    </div>
  );
}

function PedidoFila({ o }: { o: Order }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <article className="bg-surface border border-line rounded-2xl overflow-hidden">
      <button
        onClick={() => { void tap(); setAbierto(a => !a); }}
        aria-expanded={abierto}
        className="w-full flex items-center gap-3 p-3 text-left min-h-[60px]"
      >
        <LogoNegocio url={o.business?.logo_url} nombre={o.business?.name ?? 'Negocio'} size={36} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-ink truncate">{o.business?.name ?? 'Negocio'}</p>
          <p className="text-xs text-faint">
            #{o.code} · {new Date(o.created_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })} · {formatMoney(Number(o.total))}
          </p>
        </div>
        <Chip s={o.status} />
        <ChevronDown size={16} className={`text-faint shrink-0 transition-transform ${abierto ? 'rotate-180' : ''}`} />
      </button>
      {abierto && (
        <div className="animate-fade-in">
          <Detalle o={o} />
          <Link
            href={`/local?id=${o.business_id}`}
            className="flex items-center justify-center gap-1.5 min-h-[44px] border-t border-line text-sm font-medium text-brand-500"
          >
            <RotateCcw size={14} /> Volver a pedir
          </Link>
        </div>
      )}
    </article>
  );
}

function Chip({ s }: { s: OrderStatus }) {
  const c = CHIP[s] ?? CHIP.pending_payment;
  return <span className={`shrink-0 text-[0.7rem] font-semibold px-2 py-1 rounded-full ${c.cls}`}>{c.label}</span>;
}

export default function PedidosPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <PedidosInner />
    </Suspense>
  );
}
