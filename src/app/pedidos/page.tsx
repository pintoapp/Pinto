'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarDays, MessageCircle, ShoppingBag, Store } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { formatMoney } from '@/lib/money';
import { rutaLogin } from '@/lib/volver';
import { formatoCuando } from '@/lib/pedido';
import { rubroDe, type CategoriaRubro } from '@/lib/rubro';
import { tap, error as hapticError } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { SkeletonLista } from '@/components/shared/Skeleton';
import { PullToRefresh } from '@/components/shared/PullToRefresh';
import { BottomSheet } from '@/components/social/BottomSheet';
import { LogoNegocio, haceCuanto } from '@/components/social/PostCard';

/**
 * Mis pedidos y reservas.
 *
 * Las reservas (mesa, turno, lugar: según el rubro) y los pedidos para retirar que el usuario le hizo a
 * los negocios (business_requests). No hay pago por la app: se paga en el
 * local. El negocio confirma, avisa cuando está listo o dice que no; la
 * pantalla se entera por realtime (y al volver a la pestaña) sin sondear.
 *
 * Activos: pendientes, confirmados y listos. Anteriores: el resto, paginado.
 */

type Estado = 'pending' | 'accepted' | 'rejected' | 'ready' | 'completed' | 'no_show' | 'cancelled';
type Tipo = 'booking' | 'pickup';

type Solicitud = {
  id: string;
  business_id: string;
  kind: Tipo;
  status: Estado;
  code: string;
  party_size: number | null;
  for_at: string | null;
  items: { product_id: string; name: string; price: number; qty: number; line_total: number }[] | null;
  total: number;
  notes: string | null;
  reply: string | null;
  created_at: string;
  business: { name: string; logo_url: string | null; category: CategoriaRubro | null } | null;
};

const SELECT = 'id, business_id, kind, status, code, party_size, for_at, items, total, notes, reply, created_at, '
  + 'business:businesses(name, logo_url, category:business_categories(name, icon, kind, slug, catalog_label, booking_label))';
const ABIERTOS: Estado[] = ['pending', 'accepted', 'ready'];
const POR_PAGINA = 20;

/** `fem`: "reserva" (Confirmada) o "turno"/"pedido" (Confirmado). */
const CHIP: Record<Estado, { label: (fem: boolean) => string; cls: string }> = {
  pending: { label: () => 'Pendiente de confirmar', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
  accepted: { label: fem => (fem ? 'Confirmada' : 'Confirmado'), cls: 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300' },
  ready: { label: () => 'Listo para retirar', cls: 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300' },
  rejected: { label: () => 'No pudo ser', cls: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300' },
  completed: { label: fem => (fem ? 'Completada' : 'Completado'), cls: 'bg-subtle text-muted' },
  no_show: { label: () => 'No fuiste', cls: 'bg-subtle text-muted' },
  cancelled: { label: fem => (fem ? 'Cancelada' : 'Cancelado'), cls: 'bg-subtle text-faint' },
};

function PedidosInner() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'activos' | 'anteriores' | null>(null);

  const activos = useQuery({
    queryKey: ['mis_pedidos', 'activos', user?.id],
    queryFn: async () => ((await sb(supabase.from('business_requests').select(SELECT)
      .eq('user_id', user!.id).in('status', ABIERTOS)
      .order('created_at', { ascending: false }).limit(50))) ?? []) as unknown as Solicitud[],
    enabled: !!user,
  });

  const anteriores = useInfiniteQuery({
    queryKey: ['mis_pedidos', 'anteriores', user?.id],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      let q = supabase.from('business_requests').select(SELECT)
        .eq('user_id', user!.id).not('status', 'in', `(${ABIERTOS.join(',')})`)
        .order('created_at', { ascending: false })
        .limit(POR_PAGINA);
      if (pageParam) q = q.lt('created_at', pageParam);
      return ((await sb(q)) ?? []) as unknown as Solicitud[];
    },
    getNextPageParam: last => (last.length < POR_PAGINA ? undefined : last[last.length - 1].created_at),
    enabled: !!user,
  });
  const listaAnteriores = useMemo(() => anteriores.data?.pages.flat() ?? [], [anteriores.data]);

  // El negocio confirma, rechaza o marca listo: llega por realtime y se
  // recargan las dos listas (un cambio de estado mueve la tarjeta de lista).
  const uid = user?.id;
  useEffect(() => {
    if (!uid) return;
    const canal = supabase
      .channel(`mis_pedidos:${uid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'business_requests', filter: `user_id=eq.${uid}` },
        () => { void qc.invalidateQueries({ queryKey: ['mis_pedidos'] }); },
      )
      .subscribe();
    return () => { void supabase.removeChannel(canal); };
  }, [uid, qc]);

  // ── Cancelar ──
  const [aCancelar, setACancelar] = useState<Solicitud | null>(null);
  const [cancelando, setCancelando] = useState(false);
  const [errorCancelar, setErrorCancelar] = useState<string | null>(null);

  const cancelar = async () => {
    if (!aCancelar) return;
    setCancelando(true);
    setErrorCancelar(null);
    const { error } = await supabase.rpc('update_business_request', { p_id: aCancelar.id, p_status: 'cancelled' });
    setCancelando(false);
    if (error) {
      void hapticError();
      setErrorCancelar(error.message || 'No se pudo cancelar');
      return;
    }
    void tap();
    setACancelar(null);
    void qc.invalidateQueries({ queryKey: ['mis_pedidos'] });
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
        <p className="text-muted mb-3">Entrá a tu cuenta para ver tus pedidos y reservas</p>
        <Link
          href={rutaLogin('/pedidos/')}
          className="min-h-[44px] px-6 inline-flex items-center rounded-xl bg-brand-500 text-white font-semibold"
        >
          Iniciar sesión
        </Link>
      </div>
    );
  }

  const listaActivos = activos.data ?? [];
  // Sin elección explícita: Activos si hay algo en curso, si no Anteriores.
  const tabActiva = tab ?? (activos.isSuccess && !listaActivos.length && listaAnteriores.length ? 'anteriores' : 'activos');
  const nada = activos.isSuccess && anteriores.isSuccess && !listaActivos.length && !listaAnteriores.length;

  return (
    <PullToRefresh onRefresh={() => Promise.all([activos.refetch(), anteriores.refetch()])}>
      <div className="max-w-lg mx-auto pb-8">
        <header className="flex items-center gap-3 px-4 pt-6 pb-3">
          <button onClick={volver} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint">
            <ArrowLeft size={20} />
          </button>
          <div>
            <h1 className="text-xl font-display font-bold text-ink">🛍️ Mis pedidos y reservas</h1>
            <p className="text-sm text-faint">Se paga en el local, no por la app</p>
          </div>
        </header>

        {nada ? (
          <div className="text-center py-14 px-6">
            <p className="text-5xl mb-3">🛍️</p>
            <p className="font-medium text-ink-soft">Todavía no pediste ni reservaste nada</p>
            <p className="text-sm text-faint mt-1">
              Entrá a un negocio para reservar o pedir turno, o armá un pedido con lo que ofrece y pasá a retirarlo. Pagás en el local.
            </p>
            <Link href="/explorar" className="mt-5 inline-flex items-center min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
              Explorar negocios
            </Link>
          </div>
        ) : (
          <>
            <div role="tablist" aria-label="Pedidos y reservas" className="mx-4 mb-3 grid grid-cols-2 rounded-xl bg-subtle p-1">
              {([['activos', `Activos${listaActivos.length ? ` (${listaActivos.length})` : ''}`], ['anteriores', 'Anteriores']] as const).map(([t, label]) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tabActiva === t}
                  onClick={() => { void tap(); setTab(t); }}
                  className={`min-h-[40px] rounded-lg text-sm font-semibold transition ${
                    tabActiva === t ? 'bg-surface text-ink shadow-sm' : 'text-muted'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div role="tabpanel" className="px-4 space-y-3">
              {tabActiva === 'activos' ? (
                <QueryState
                  isLoading={activos.isLoading}
                  error={activos.error}
                  onRetry={() => void activos.refetch()}
                  isRetrying={activos.isFetching}
                  isEmpty={!listaActivos.length}
                  skeleton={<SkeletonLista cuantos={2} />}
                  emptyIcon="📭"
                  emptyTitle="No tenés nada en curso"
                  emptyText="Lo que pidas o reserves aparece acá hasta que lo retires o vayas."
                >
                  {listaActivos.map(s => (
                    <Tarjeta key={s.id} s={s} onCancelar={() => { setErrorCancelar(null); setACancelar(s); }} />
                  ))}
                </QueryState>
              ) : (
                <QueryState
                  isLoading={anteriores.isLoading}
                  error={anteriores.error}
                  onRetry={() => void anteriores.refetch()}
                  isRetrying={anteriores.isFetching}
                  isEmpty={!listaAnteriores.length}
                  skeleton={<SkeletonLista cuantos={3} variante="fila" />}
                  emptyIcon="🗂️"
                  emptyTitle="Todavía no hay nada anterior"
                >
                  {listaAnteriores.map(s => <Tarjeta key={s.id} s={s} compacta />)}
                  {anteriores.hasNextPage && (
                    <button
                      onClick={() => void anteriores.fetchNextPage()}
                      disabled={anteriores.isFetchingNextPage}
                      className="w-full min-h-[44px] text-sm font-medium text-muted bg-surface border border-line rounded-xl disabled:opacity-50"
                    >
                      {anteriores.isFetchingNextPage ? 'Cargando…' : 'Ver más'}
                    </button>
                  )}
                </QueryState>
              )}
            </div>
          </>
        )}

        <BottomSheet
          open={!!aCancelar}
          onClose={() => { if (!cancelando) setACancelar(null); }}
          title={aCancelar ? tituloCancelar(aCancelar) : ''}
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
            {aCancelar?.business?.name ?? 'El negocio'} recibe un aviso de que cancelaste
            {aCancelar ? ` (código ${aCancelar.code})` : ''}. No se te cobra nada.
          </p>
        </BottomSheet>
      </div>
    </PullToRefresh>
  );
}

// ─── Tarjeta ───

function Tarjeta({ s, compacta = false, onCancelar }: { s: Solicitud; compacta?: boolean; onCancelar?: () => void }) {
  const nombre = s.business?.name ?? 'Negocio';
  const abierto = ABIERTOS.includes(s.status);
  const cancelable = s.status === 'pending' || s.status === 'accepted';
  const items = Array.isArray(s.items) ? s.items : [];
  const reserva = s.kind === 'booking';
  const vocab = rubroDe(s.business?.category ?? null).reserva;

  return (
    <article className={`bg-surface border border-line rounded-2xl shadow-sm overflow-hidden animate-fade-in ${compacta ? 'opacity-95' : ''}`}>
      <div className="flex items-center gap-3 p-4 pb-3">
        <Link href={`/local?id=${s.business_id}`} className="flex items-center gap-3 flex-1 min-w-0">
          <LogoNegocio url={s.business?.logo_url} nombre={nombre} size={compacta ? 36 : 40} />
          <div className="min-w-0">
            <p className="font-semibold text-ink truncate">{nombre}</p>
            <p className="text-xs text-faint flex items-center gap-1">
              {reserva ? <CalendarDays size={12} aria-hidden /> : <ShoppingBag size={12} aria-hidden />}
              <span className="truncate">
                {reserva
                  ? (vocab.conPersonas
                    ? `${vocab.nombre} · ${s.party_size === 1 ? '1 persona' : `${s.party_size ?? '?'} personas`}`
                    : vocab.nombre)
                  : 'Pedido para retirar'}
              </span>
            </p>
          </div>
        </Link>
        <Chip s={s.status} fem={reserva && vocab.femenino} />
      </div>

      <div className="px-4 pb-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted">{reserva ? 'Para' : 'Retiro'}</p>
          <p className="text-sm font-semibold text-ink">{formatoCuando(s.for_at)}</p>
          <p className="text-[0.7rem] text-faint mt-0.5">{reserva && vocab.nombre.startsWith('Reserva') ? 'Reservaste' : 'Pediste'} {haceCuanto(s.created_at)}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-xs text-muted">{s.status === 'ready' ? '¡Está listo! Decí' : 'Código'}</p>
          <p
            className={`font-display font-black tracking-[0.15em] text-ink ${abierto && !compacta ? 'text-4xl' : 'text-lg'}`}
            aria-label={`Código ${s.code.split('').join(' ')}`}
          >
            {s.code}
          </p>
        </div>
      </div>

      {s.reply && (
        <div className="mx-4 mb-3 rounded-xl bg-subtle px-3 py-2">
          <p className="text-[0.7rem] font-semibold text-muted flex items-center gap-1"><Store size={12} aria-hidden /> {nombre}</p>
          <p className="text-sm text-ink-soft mt-0.5">“{s.reply}”</p>
        </div>
      )}

      {!reserva && items.length > 0 && (
        <div className="px-4 pb-3 border-t border-line pt-3">
          <ul className="space-y-1">
            {items.map((it, i) => (
              <li key={`${it.product_id}-${i}`} className="flex justify-between gap-2 text-sm">
                <span className="text-ink-soft"><span className="font-semibold text-ink">{it.qty}×</span> {it.name}</span>
                <span className="text-muted shrink-0">{formatMoney(Number(it.line_total))}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-between mt-2 pt-2 border-t border-dashed border-line font-semibold text-ink">
            <span>Total</span>
            <span>{formatMoney(Number(s.total))}</span>
          </div>
          {abierto && <p className="text-[0.7rem] text-faint mt-1">Pagás en el local al retirar.</p>}
        </div>
      )}

      {s.notes && <p className="px-4 pb-3 text-xs text-muted italic">Tu nota: “{s.notes}”</p>}

      <div className="flex border-t border-line divide-x divide-line text-sm font-medium">
        {cancelable && onCancelar && (
          <button onClick={onCancelar} className="flex-1 min-h-[44px] text-red-500">
            Cancelar
          </button>
        )}
        <Link href={`/mensajes?id=${s.business_id}`} className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 text-brand-500">
          <MessageCircle size={15} /> Escribir al negocio
        </Link>
        {(!cancelable || compacta) && (
          <Link href={`/local?id=${s.business_id}`} className="flex-1 min-h-[44px] flex items-center justify-center text-muted">
            {reserva ? 'Ver el local' : 'Volver a pedir'}
          </Link>
        )}
      </div>
    </article>
  );
}

function tituloCancelar(s: Solicitud): string {
  if (s.kind !== 'booking') return '¿Cancelar el pedido?';
  const v = rubroDe(s.business?.category ?? null).reserva;
  return `¿Cancelar ${v.femenino ? 'la' : 'el'} ${v.nombre.toLowerCase()}?`;
}

function Chip({ s, fem }: { s: Estado; fem: boolean }) {
  const c = CHIP[s] ?? CHIP.pending;
  return (
    <span className={`shrink-0 max-w-[8rem] text-center leading-tight text-[0.7rem] font-semibold px-2 py-1 rounded-full ${c.cls}`}>
      {c.label(fem)}
    </span>
  );
}

export default function PedidosPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <PedidosInner />
    </Suspense>
  );
}
