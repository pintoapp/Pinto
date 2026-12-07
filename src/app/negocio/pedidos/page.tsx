'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, Package, MessageCircle, PackageCheck, ShoppingBag, Star, UserCheck, UserX, Users, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { sbList } from '@/lib/sb';
import { useMyBusiness } from '@/lib/business';
import { formatMoney } from '@/lib/money';
import { RUBROS, rubroDe, type Rubro } from '@/lib/rubro';
import { aviso, exito, error as hapticError, golpe, tap } from '@/lib/haptics';
import {
  REQUESTS_KEY, cuandoCorto, primerNombre,
  type BusinessPedidosCols, type BusinessRequest, type RequestStatus,
} from '@/lib/negocioPedidos';
import { perkDe, redeemPlusPerk, type BusinessPlusCols, type PlusRedeemResult } from '@/lib/negocioPlus';
import { SkeletonLista } from '@/components/shared/Skeleton';
import { Banner, BottomSheet, BusinessGate, ConfirmSheet, PageHeader, errMsg, haceCuanto } from '@/components/business/kit';

/**
 * Pedidos y reservas que llegan por Pintó (028).
 *
 * El negocio paga la mensualidad para que Pintó le traiga gente: esta es la
 * pantalla donde esa gente aparece con nombre y cara. Si un pedido queda sin
 * contestar, el cliente se va y el negocio nunca se entera de que Pintó se
 * lo había traído. Por eso lo nuevo va arriba con dos botones grandes y la
 * bandeja se actualiza sola.
 *
 * Nada se cobra acá: el cliente paga en el local. Los cambios de estado van
 * por update_business_request(), que valida las transiciones y le avisa al
 * cliente.
 *
 * Llegan por Realtime (business_requests está en la publicación desde 028)
 * y, por si el socket se cae —pasa con la pantalla apagada—, se consulta
 * cada 30 s. Lo que llegue primero gana.
 *
 * Clientes Pintó Plus (030): sus pedidos y reservas van primero en cada
 * grupo, con una etiqueta dorada, y una vez entregados (dentro de las 12 h)
 * se les puede aplicar el beneficio Plus del local desde acá.
 */

/** Plus primero; el resto queda en el orden que traía. */
function plusPrimero(list: BusinessRequest[]): BusinessRequest[] {
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(!!b.r.is_plus) - Number(!!a.r.is_plus) || a.i - b.i)
    .map((x) => x.r);
}

const DOCE_HORAS = 12 * 3_600_000;

/** Se le puede aplicar el beneficio Plus: Plus, entregado/vino, hace menos de 12 h. */
function plusAplicable(r: BusinessRequest): boolean {
  return !!r.is_plus && r.status === 'completed' && !!r.completed_at
    && Date.now() - new Date(r.completed_at).getTime() < DOCE_HORAS;
}

const SELECT = '*, customer:profiles!user_id(full_name, avatar_url)';
const ABIERTOS: RequestStatus[] = ['pending', 'accepted', 'ready'];
const CERRADOS: RequestStatus[] = ['rejected', 'completed', 'no_show', 'cancelled'];

/** El vocabulario del negocio (mesa, turno, lugar) para las piezas de abajo. */
const RubroCtx = createContext<Rubro>(RUBROS.tienda);

const RESPUESTAS = {
  booking: ['No hay lugar a esa hora', 'Ese día estamos cerrados', '¿Te sirve un rato más tarde?', 'Somos pocos para ese grupo'],
  pickup: ['Se terminó ese producto', 'Hoy no estamos tomando pedidos', 'Estamos por cerrar', 'Escribinos y lo armamos'],
};

const MAX_REPLY = 200;

export default function PedidosNegocioPage() {
  const queryClient = useQueryClient();
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const bid = business?.id;
  const [actionError, setActionError] = useState('');
  const [rechazar, setRechazar] = useState<BusinessRequest | null>(null);
  const [noVino, setNoVino] = useState<BusinessRequest | null>(null);
  const [verHistorial, setVerHistorial] = useState(false);
  const [, setTick] = useState(0);

  const activeKey = useMemo(() => [...REQUESTS_KEY, 'active', bid] as const, [bid]);

  const activeQ = useQuery({
    queryKey: activeKey,
    queryFn: () =>
      sbList<BusinessRequest>(
        supabase.from('business_requests').select(SELECT).eq('business_id', bid!)
          .in('status', ABIERTOS)
          .order('created_at', { ascending: true })
          .limit(200),
      ),
    enabled: !!bid,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });

  const historyQ = useQuery({
    queryKey: [...REQUESTS_KEY, 'history', bid],
    queryFn: () =>
      sbList<BusinessRequest>(
        supabase.from('business_requests').select(SELECT).eq('business_id', bid!)
          .in('status', CERRADOS)
          .order('updated_at', { ascending: false })
          .limit(40),
      ),
    enabled: !!bid && verHistorial,
  });

  const refreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
  }, [queryClient]);

  // Realtime propio de la pantalla. El canal se saca al salir: si quedaba
  // colgado, cada visita sumaba otro.
  useEffect(() => {
    if (!bid) return;
    const channel = supabase
      .channel(`breq-inbox-${bid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_requests', filter: `business_id=eq.${bid}` }, () => refreshAll())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [bid, refreshAll]);

  // "hace 3 min" tiene que avanzar solo aunque no llegue nada.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const active = useMemo(() => activeQ.data ?? [], [activeQ.data]);
  const nuevos = useMemo(() => plusPrimero(active.filter((r) => r.status === 'pending')), [active]);
  // En curso: primero lo que tiene hora más cerca. Un pedido "cuanto antes"
  // va por su hora de llegada.
  const enCurso = useMemo(
    () => plusPrimero(active
      .filter((r) => r.status === 'accepted' || r.status === 'ready')
      .sort((a, b) => new Date(a.for_at ?? a.created_at).getTime() - new Date(b.for_at ?? b.created_at).getTime())),
    [active],
  );

  // Beneficio Plus (030). El resultado se guarda por pedido: si se aplica
  // desde el aviso de arriba, el historial ya lo muestra aplicado.
  const tienePerk = !!perkDe(business as (typeof business & BusinessPlusCols) | null);
  const [plusRes, setPlusRes] = useState<Record<string, PlusRedeemResult>>({});
  const [plusBusy, setPlusBusy] = useState<string | null>(null);
  // El último Plus que se marcó entregado: se ofrece el beneficio arriba,
  // porque la tarjeta se va de "En curso" en el acto.
  const [plusEntregado, setPlusEntregado] = useState<BusinessRequest | null>(null);

  const aplicarPlus = async (req: BusinessRequest) => {
    if (plusBusy) return;
    void tap();
    setPlusBusy(req.id);
    const res = await redeemPlusPerk({ p_request_id: req.id });
    setPlusBusy(null);
    setPlusRes((m) => ({ ...m, [req.id]: res }));
    if (res.ok) {
      void exito();
      void queryClient.invalidateQueries({ queryKey: ['business_plus_report'] });
    } else {
      void hapticError();
    }
  };

  const plusBoton = (r: BusinessRequest) =>
    tienePerk && plusAplicable(r) ? (
      <PlusPerkButton res={plusRes[r.id]} busy={plusBusy === r.id} disabled={!!plusBusy} onApply={() => { void aplicarPlus(r); }} />
    ) : undefined;

  const recien = useRecienLlegados(nuevos, activeQ.isSuccess);

  const update = useMutation({
    mutationFn: async ({ req, to, reply }: { req: BusinessRequest; to: RequestStatus; reply?: string }) => {
      const { error: e } = await supabase.rpc('update_business_request', {
        p_id: req.id, p_status: to, p_reply: reply?.trim() ? reply.trim() : null,
      });
      if (e) throw e;
    },
    // Optimista: la tarjeta salta de sección en el acto. Con el local lleno
    // nadie espera a ver si el toque "agarró".
    onMutate: async ({ req, to }) => {
      void golpe();
      setActionError('');
      await queryClient.cancelQueries({ queryKey: activeKey });
      const prev = queryClient.getQueryData<BusinessRequest[]>(activeKey);
      queryClient.setQueryData<BusinessRequest[]>(activeKey, (old) =>
        (old ?? []).flatMap((r) => (r.id !== req.id ? [r] : ABIERTOS.includes(to) ? [{ ...r, status: to }] : [])));
      return { prev };
    },
    onSuccess: (_d, { req, to }) => {
      if (to === 'accepted' || to === 'completed') void exito();
      if (to === 'completed' && req.is_plus) {
        setPlusEntregado({ ...req, status: 'completed', completed_at: new Date().toISOString() });
      }
      setRechazar(null);
      setNoVino(null);
    },
    onError: (e, _v, ctx) => {
      void hapticError();
      if (ctx?.prev) queryClient.setQueryData(activeKey, ctx.prev);
      setActionError(errMsg(e, 'No se pudo actualizar. Probá de nuevo.'));
      setRechazar(null);
      setNoVino(null);
    },
    onSettled: refreshAll,
  });

  const busyId = update.isPending ? update.variables?.req.id : undefined;
  const cols = business as (typeof business & BusinessPedidosCols) | null;
  const rubro = rubroDe(business);
  // undefined = la columna todavía no llegó (falta 028): no se asusta a nadie.
  const nada = cols?.accepts_bookings === false && cols?.accepts_pickup === false;

  return (
    <RubroCtx.Provider value={rubro}>
    <div className="max-w-lg mx-auto pb-[calc(5rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader
        title="Pedidos y reservas"
        subtitle={nuevos.length ? `${nuevos.length} por responder · se actualiza solo` : 'Se actualiza solo'}
      />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
        skeleton={<div className="px-4"><SkeletonLista cuantos={3} /></div>}
      >
        <div className="px-4 space-y-5">
          {actionError && <Banner tone="error" onClose={() => setActionError('')}>{actionError}</Banner>}

          {plusEntregado && tienePerk && (
            <div className="rounded-3xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-500/15 dark:border-amber-500/60 p-4">
              <div className="flex items-start gap-2">
                <p className="flex-1 text-sm font-bold text-amber-900 dark:text-amber-100">
                  ⭐ {primerNombre(plusEntregado.customer?.full_name)} es Plus: le corresponde {perkDe(business as (typeof business & BusinessPlusCols) | null)?.perk}
                </p>
                <button type="button" onClick={() => setPlusEntregado(null)} aria-label="Cerrar aviso"
                  className="-m-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-amber-800 dark:text-amber-200 opacity-70">
                  <X size={16} />
                </button>
              </div>
              <div className="mt-2">
                <PlusPerkButton
                  res={plusRes[plusEntregado.id]}
                  busy={plusBusy === plusEntregado.id}
                  disabled={!!plusBusy}
                  onApply={() => { void aplicarPlus(plusEntregado); }}
                />
              </div>
            </div>
          )}

          {business && nada && (
            <Banner tone="warn" title="No estás recibiendo pedidos ni reservas">
              Tus clientes no ven los botones para pedir o reservar.{' '}
              <Link href="/negocio/ajustes/" className="underline font-semibold">Activalos en Ajustes</Link>.
            </Banner>
          )}

          {activeQ.isLoading ? (
            <SkeletonLista cuantos={3} />
          ) : activeQ.error ? (
            <Banner tone="error" title="No pudimos cargar los pedidos">
              <button onClick={refreshAll} className="underline font-semibold min-h-[44px]">Reintentar</button>
            </Banner>
          ) : (
            <>
              <Seccion titulo="Nuevos" cuenta={nuevos.length} destacada>
                {nuevos.length === 0 ? (
                  <Vacio
                    icon="🛎️"
                    titulo="Nada nuevo por ahora"
                    texto="Cuando alguien te pida o reserve por Pintó, aparece acá y te llega un aviso. Contestá rápido: es gente que Pintó te trae."
                  />
                ) : (
                  nuevos.map((r) => (
                    <RequestCard
                      key={r.id}
                      req={r}
                      recien={recien.has(r.id)}
                      busy={busyId === r.id}
                      acciones={
                        <div className="grid grid-cols-2 gap-2">
                          <BotonGrande onClick={() => update.mutate({ req: r, to: 'accepted' })} disabled={busyId === r.id} cls="bg-brand-500 shadow-brand-500/30 text-white" Icon={Check}>
                            Aceptar
                          </BotonGrande>
                          <BotonGrande onClick={() => { void aviso(); setRechazar(r); }} disabled={busyId === r.id} cls="bg-surface border border-line-strong text-ink-soft shadow-none" Icon={X}>
                            No puedo
                          </BotonGrande>
                        </div>
                      }
                    />
                  ))
                )}
              </Seccion>

              <Seccion titulo="En curso" cuenta={enCurso.length}>
                {enCurso.length === 0 ? (
                  <Vacio icon="🗓️" titulo="Nada en curso" texto="Lo que aceptás pasa acá hasta que la persona viene o retira." />
                ) : (
                  enCurso.map((r) => (
                    <RequestCard key={r.id} req={r} busy={busyId === r.id} acciones={<AccionesEnCurso req={r} busy={busyId === r.id} onAdvance={(to) => update.mutate({ req: r, to })} onNoVino={() => { void aviso(); setNoVino(r); }} />} />
                  ))
                )}
              </Seccion>
            </>
          )}

          <section>
            {!verHistorial ? (
              <button
                type="button"
                onClick={() => { void tap(); setVerHistorial(true); }}
                className="w-full min-h-[48px] rounded-2xl border border-dashed border-line-strong text-sm font-semibold text-muted"
              >
                Ver historial
              </button>
            ) : (
              <Seccion titulo="Historial">
                {historyQ.isLoading ? (
                  <SkeletonLista cuantos={2} variante="fila" />
                ) : historyQ.error ? (
                  <Banner tone="error" title="No pudimos cargar el historial">
                    <button onClick={() => { void historyQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
                  </Banner>
                ) : (historyQ.data ?? []).length === 0 ? (
                  <Vacio icon="🗂️" titulo="Todavía no hay historial" texto="Lo que se entrega, se rechaza o se cancela queda guardado acá." />
                ) : (
                  (historyQ.data ?? []).map((r) => <RequestCard key={r.id} req={r} compacta plusAccion={plusBoton(r)} />)
                )}
              </Seccion>
            )}
          </section>

          <p className="text-xs text-faint text-center px-4">
            Todo lo que se completa acá suma en{' '}
            <Link href="/negocio/resultados/" className="underline font-semibold">Lo que Pintó te trajo</Link>.
          </p>
        </div>
      </BusinessGate>

      <RechazarSheet
        req={rechazar}
        busy={update.isPending}
        onCancel={() => setRechazar(null)}
        onConfirm={(reply) => { if (rechazar) update.mutate({ req: rechazar, to: 'rejected', reply }); }}
      />

      <ConfirmSheet
        open={!!noVino}
        title={noVino?.kind === 'pickup' ? '¿No lo retiró?' : '¿No vino?'}
        confirmLabel={noVino?.kind === 'pickup' ? 'No lo retiró' : 'No vino'}
        danger
        busy={update.isPending}
        onCancel={() => setNoVino(null)}
        onConfirm={() => { if (noVino) update.mutate({ req: noVino, to: 'no_show' }); }}
      >
        <p>
          {noVino ? primerNombre(noVino.customer?.full_name) : 'La persona'}
          {noVino?.kind === 'pickup' ? ' no pasó a buscar su pedido.' : ` no vino a su ${rubro.reserva.nombre.toLowerCase()}.`} Queda en el historial como ausente.
        </p>
        <p className="text-muted">Si vino y te olvidaste de marcarlo, tocá Cancelar y marcalo como {noVino?.kind === 'pickup' ? 'entregado' : '“Vino”'}.</p>
      </ConfirmSheet>
    </div>
    </RubroCtx.Provider>
  );
}

// ------------------------------------------------------------
// Piezas
// ------------------------------------------------------------

function Seccion({ titulo, cuenta, destacada, children }: { titulo: string; cuenta?: number; destacada?: boolean; children: ReactNode }) {
  return (
    <section aria-label={titulo}>
      <h2 className="flex items-center gap-2 font-display font-bold text-ink mb-2 px-1">
        {titulo}
        {!!cuenta && (
          <span className={`min-w-[22px] h-[22px] px-1.5 rounded-full text-xs font-bold flex items-center justify-center ${
            destacada ? 'bg-brand-500 text-white' : 'bg-subtle text-muted'
          }`}>{cuenta}</span>
        )}
      </h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Vacio({ icon, titulo, texto }: { icon: string; titulo: string; texto: string }) {
  return (
    <div className="text-center py-7 px-6 rounded-3xl border border-dashed border-line-strong">
      <p className="text-4xl mb-2" aria-hidden>{icon}</p>
      <p className="font-display font-bold text-ink text-sm">{titulo}</p>
      <p className="text-xs text-muted mt-1">{texto}</p>
    </div>
  );
}

function BotonGrande({
  onClick, disabled, cls, Icon, children,
}: { onClick: () => void; disabled?: boolean; cls: string; Icon: typeof Check; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`w-full min-h-[56px] rounded-2xl font-bold text-base flex items-center justify-center gap-2 shadow-md active:scale-[0.98] transition disabled:opacity-60 ${cls}`}
    >
      <Icon size={20} /> {children}
    </button>
  );
}

function AccionesEnCurso({
  req: r, busy, onAdvance, onNoVino,
}: { req: BusinessRequest; busy: boolean; onAdvance: (to: RequestStatus) => void; onNoVino: () => void }) {
  if (r.kind === 'pickup') {
    return (
      <div className="space-y-2">
        {r.status === 'accepted' ? (
          <BotonGrande onClick={() => onAdvance('ready')} disabled={busy} cls="bg-accent-500 shadow-accent-500/30 text-white" Icon={Package}>
            Marcar listo
          </BotonGrande>
        ) : (
          <BotonGrande onClick={() => onAdvance('completed')} disabled={busy} cls="bg-green-600 shadow-green-600/30 text-white" Icon={PackageCheck}>
            Entregado
          </BotonGrande>
        )}
        <div className="flex gap-2">
          {r.status === 'accepted' && (
            <button type="button" onClick={() => onAdvance('completed')} disabled={busy}
              className="flex-1 min-h-[44px] rounded-xl border border-line-strong text-sm font-semibold text-ink-soft disabled:opacity-50">
              Ya lo retiró
            </button>
          )}
          <button type="button" onClick={onNoVino} disabled={busy}
            className="flex-1 min-h-[44px] rounded-xl border border-line-strong text-sm font-semibold text-muted disabled:opacity-50">
            No lo retiró
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      <BotonGrande onClick={() => onAdvance('completed')} disabled={busy} cls="bg-green-600 shadow-green-600/30 text-white" Icon={UserCheck}>
        Vino
      </BotonGrande>
      <BotonGrande onClick={onNoVino} disabled={busy} cls="bg-surface border border-line-strong text-muted shadow-none" Icon={UserX}>
        No vino
      </BotonGrande>
    </div>
  );
}

/** `fem`: la reserva es femenina ("Confirmada"); un turno no ("Confirmado"). */
const ESTADO: Record<RequestStatus, { label: (k: BusinessRequest['kind'], fem: boolean) => string; cls: string }> = {
  pending: { label: () => 'Nuevo', cls: 'bg-brand-500 text-white' },
  accepted: { label: (k, fem) => (k === 'booking' ? (fem ? 'Confirmada' : 'Confirmado') : 'Preparando'), cls: 'bg-accent-50 text-accent-700 dark:bg-accent-500/15 dark:text-accent-200' },
  ready: { label: () => 'Listo para retirar', cls: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300' },
  completed: { label: (k) => (k === 'booking' ? 'Vino' : 'Entregado'), cls: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300' },
  no_show: { label: (k) => (k === 'booking' ? 'No vino' : 'No lo retiró'), cls: 'bg-yellow-50 text-yellow-800 dark:bg-yellow-500/15 dark:text-yellow-200' },
  rejected: { label: () => 'Rechazado', cls: 'bg-subtle text-muted' },
  cancelled: { label: () => 'Cancelado', cls: 'bg-subtle text-muted' },
};

function Avatar({ url, nombre }: { url: string | null | undefined; nombre: string }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" className="w-11 h-11 rounded-full object-cover bg-subtle shrink-0" />;
  }
  return (
    <span className="w-11 h-11 rounded-full bg-gradient-to-br from-brand-400 to-accent-500 text-white font-bold flex items-center justify-center shrink-0" aria-hidden>
      {nombre.charAt(0).toUpperCase()}
    </span>
  );
}

function PlusPerkButton({
  res, busy, disabled, onApply,
}: { res: PlusRedeemResult | undefined; busy: boolean; disabled: boolean; onApply: () => void }) {
  if (res?.ok) {
    return (
      <p className="text-xs font-semibold text-green-700 dark:text-green-300">
        ✅ Beneficio Plus aplicado{res.perk ? `: ${res.perk}` : ''}
      </p>
    );
  }
  // "Ya usó su beneficio Plus hoy": se muestra y el botón queda apagado.
  const yaUsado = !!res && /ya usó/i.test(res.error ?? '');
  return (
    <div className="space-y-1.5">
      {res && !res.ok && (
        <p className="text-xs font-medium text-red-700 dark:text-red-300 break-words">⚠️ {res.error}</p>
      )}
      {!yaUsado && (
        <button
          type="button"
          onClick={onApply}
          disabled={disabled}
          className="w-full min-h-[44px] rounded-xl bg-amber-400 text-amber-950 text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 active:scale-[0.98] transition"
        >
          <Star size={16} fill="currentColor" /> {busy ? 'Aplicando…' : 'Aplicar beneficio Plus'}
        </button>
      )}
    </div>
  );
}

function PlusChip() {
  return (
    <span className="shrink-0 inline-flex items-center gap-0.5 text-[0.6rem] font-bold px-1.5 py-0.5 rounded-full bg-amber-400 text-amber-950">
      ⭐ Plus
    </span>
  );
}

function RequestCard({
  req: r, acciones, busy, recien, compacta, plusAccion,
}: { req: BusinessRequest; acciones?: ReactNode; busy?: boolean; recien?: boolean; compacta?: boolean; plusAccion?: ReactNode }) {
  const nombre = primerNombre(r.customer?.full_name);
  const estado = ESTADO[r.status];
  const esReserva = r.kind === 'booking';
  const items = r.items ?? [];
  const rubro = useContext(RubroCtx);
  const conPersonas = rubro.reserva.conPersonas || (r.party_size ?? 1) > 1;

  return (
    <article
      className={`rounded-3xl border bg-surface shadow-sm overflow-hidden transition ${
        recien ? 'border-brand-300 ring-4 ring-brand-500/25 animate-bounce-in'
          : r.status === 'pending' ? 'border-brand-200 dark:border-brand-500/40' : 'border-line'
      } ${busy ? 'opacity-70' : ''}`}
    >
      <div className={compacta ? 'p-3' : 'p-4'}>
        <div className="flex items-start gap-3">
          <Avatar url={r.customer?.avatar_url} nombre={nombre} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <p className="font-bold text-ink truncate">{nombre}</p>
              {r.is_plus && <PlusChip />}
              {recien && <span className="text-[0.6rem] font-bold px-1.5 py-0.5 rounded-full bg-brand-500 text-white">RECIÉN</span>}
            </div>
            <p className="text-xs text-muted flex items-center gap-1">
              {esReserva ? <CalendarDays size={12} /> : <ShoppingBag size={12} />}
              {esReserva ? rubro.reserva.nombre : 'Pedido para retirar'} · {haceCuanto(r.created_at)}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-mono font-black text-lg tracking-wider text-ink leading-none">{r.code}</p>
            <span className={`inline-block mt-1 text-[0.65rem] font-bold px-2 py-0.5 rounded-full ${estado.cls}`}>{estado.label(r.kind, rubro.reserva.femenino)}</span>
          </div>
        </div>

        {esReserva ? (
          <div className="mt-3 flex items-center gap-3 rounded-2xl bg-subtle px-3.5 py-2.5">
            {conPersonas ? (
              <>
                <span className="flex items-center gap-1.5 font-display font-bold text-ink text-lg">
                  <Users size={18} className="text-brand-500" /> {r.party_size ?? 1}
                </span>
                <span className="text-ink-soft text-sm">{(r.party_size ?? 1) === 1 ? 'persona' : 'personas'}</span>
              </>
            ) : (
              <span className="flex items-center gap-1.5 text-ink-soft text-sm font-semibold">
                <CalendarDays size={18} className="text-brand-500" /> {rubro.reserva.nombre}
              </span>
            )}
            <span className="ml-auto font-display font-bold text-ink">{cuandoCorto(r.for_at)}</span>
          </div>
        ) : (
          <div className="mt-3 rounded-2xl bg-subtle px-3.5 py-2.5">
            {!compacta && (
              <ul className="space-y-1">
                {items.map((it, i) => (
                  <li key={`${it.product_id}-${i}`} className="flex items-baseline gap-2 text-sm">
                    <span className="font-bold text-brand-600 w-7 shrink-0">{it.qty}×</span>
                    <span className="flex-1 text-ink">{it.name}</span>
                    <span className="text-muted text-xs">{formatMoney(Number(it.line_total))}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className={`flex items-baseline justify-between ${compacta ? '' : 'mt-2 pt-2 border-t border-line'}`}>
              <span className="text-xs text-muted">
                {compacta ? `${items.length} ${items.length === 1 ? 'producto' : 'productos'} · ` : ''}Cobrás en el local
              </span>
              <span className="font-display font-bold text-ink">{formatMoney(Number(r.total))}</span>
            </div>
            <p className="text-xs text-ink-soft mt-1">
              {r.for_at ? `Para ${cuandoCorto(r.for_at)}` : 'Lo antes posible'}
            </p>
          </div>
        )}

        {r.notes && !compacta && (
          <p className="mt-3 text-sm rounded-xl bg-yellow-50 dark:bg-yellow-500/15 text-yellow-900 dark:text-yellow-100 px-3 py-2 break-words">
            📝 {r.notes}
          </p>
        )}
        {r.reply && !compacta && (
          <p className="mt-2 text-xs text-muted break-words">Le contestaste: “{r.reply}”</p>
        )}
        {plusAccion && <div className="mt-3">{plusAccion}</div>}
      </div>

      {!compacta && (
        <div className="px-4 pb-4 space-y-2">
          {acciones}
          <Link
            href={`/negocio/mensajes/?user=${r.user_id}`}
            onClick={() => { void tap(); }}
            className="w-full min-h-[44px] rounded-xl flex items-center justify-center gap-1.5 text-sm font-semibold text-ink-soft active:bg-subtle"
          >
            <MessageCircle size={16} /> Escribir a {nombre}
          </Link>
        </div>
      )}
    </article>
  );
}

function RechazarSheet({
  req, busy, onCancel, onConfirm,
}: { req: BusinessRequest | null; busy: boolean; onCancel: () => void; onConfirm: (reply: string) => void }) {
  const [texto, setTexto] = useState('');
  useEffect(() => { if (req) setTexto(''); }, [req]);
  const chips = req ? RESPUESTAS[req.kind] : [];
  const rubro = useContext(RubroCtx);
  const nombre = primerNombre(req?.customer?.full_name, 'la persona');

  return (
    <BottomSheet
      open={!!req}
      onClose={busy ? () => {} : onCancel}
      title={req?.kind === 'booking' ? `No podés tomar ${rubro.reserva.femenino ? 'esta' : 'este'} ${rubro.reserva.nombre.toLowerCase()}` : 'No podés tomar este pedido'}
      footer={
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} disabled={busy}
            className="flex-1 min-h-[48px] rounded-xl border border-line-strong text-ink-soft font-semibold text-sm disabled:opacity-50">
            Volver
          </button>
          <button type="button" onClick={() => onConfirm(texto)} disabled={busy}
            className="flex-1 min-h-[48px] rounded-xl font-bold text-sm text-white bg-ink disabled:opacity-60 active:scale-[0.98] transition">
            {busy ? 'Un momento…' : texto.trim() ? 'Enviar y rechazar' : 'Rechazar'}
          </button>
        </div>
      }
    >
      <p className="text-sm text-ink-soft">
        Le avisamos a {nombre}. Un motivo corto ayuda a que vuelva otro día (es opcional).
      </p>
      <div className="flex flex-wrap gap-2 mt-3">
        {chips.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => { void tap(); setTexto(c); }}
            className={`min-h-[40px] px-3 rounded-full text-sm border transition ${
              texto === c ? 'bg-ink text-canvas border-ink' : 'bg-subtle text-ink-soft border-transparent'
            }`}
          >
            {c}
          </button>
        ))}
      </div>
      <textarea
        value={texto}
        onChange={(e) => setTexto(e.target.value.slice(0, MAX_REPLY))}
        rows={2}
        maxLength={MAX_REPLY}
        placeholder="Escribí otro motivo…"
        className="mt-3 w-full px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-brand-400 resize-none"
      />
      <p className="text-xs text-faint text-right">{texto.length}/{MAX_REPLY}</p>
    </BottomSheet>
  );
}

// ------------------------------------------------------------
// Llegó uno nuevo
// ------------------------------------------------------------

/**
 * Ids de pendientes que aparecieron con la pantalla abierta, durante unos
 * segundos. La tarjeta se resalta y el teléfono vibra; sin sonido (el dueño
 * puede estar atendiendo). La primera carga no cuenta: abrir la pantalla
 * con tres pedidos esperando no es "llegó uno".
 *
 * También pone el contador en el título de la pestaña.
 */
function useRecienLlegados(pendientes: BusinessRequest[], loaded: boolean): Set<string> {
  const known = useRef<Set<string> | null>(null);
  const [recien, setRecien] = useState<Set<string>>(() => new Set());
  // Los timers van aparte del efecto: si se limpiaban en su cleanup, el
  // próximo refresco de la lista los cortaba y el resaltado no se iba más.
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  useEffect(() => {
    // Hasta la primera respuesta la lista está vacía: tomarla como punto de
    // partida haría "llegar" todo lo que ya esperaba.
    if (!loaded) return;
    const ids = new Set(pendientes.map((r) => r.id));
    if (known.current === null) { known.current = ids; return; }
    const nuevos = pendientes.filter((r) => !known.current!.has(r.id)).map((r) => r.id);
    known.current = ids;
    if (!nuevos.length) return;

    void aviso();
    setRecien((s) => { const n = new Set(s); nuevos.forEach((id) => n.add(id)); return n; });
    timers.current.push(setTimeout(() => {
      setRecien((s) => {
        const n = new Set(s);
        nuevos.forEach((id) => n.delete(id));
        return n;
      });
    }, 8_000));
  }, [pendientes, loaded]);

  useEffect(() => {
    document.title = pendientes.length ? `(${pendientes.length}) Pedidos y reservas · Pintó` : 'Pedidos y reservas · Pintó';
    return () => { document.title = 'Pintó'; };
  }, [pendientes.length]);

  return recien;
}
