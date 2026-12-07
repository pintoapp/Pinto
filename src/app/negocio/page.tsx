'use client';

import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle, XCircle, UserCircle } from 'lucide-react';
import Link from 'next/link';
import { parseMoney, formatMoney } from '@/lib/money';
import { useMemo, useState } from 'react';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import type { BusinessLimits } from '@/types/database';
import { useMyBusiness, MY_BUSINESS_KEY } from '@/lib/business';
import { exito, error as hapticError, aviso } from '@/lib/haptics';
import { NegocioHub } from '@/components/business/NegocioHub';
import { rangoEsteMes, usePendingRequestsCount, useValueReport } from '@/lib/negocioPedidos';
import type { BusinessPlusCols } from '@/lib/negocioPlus';
import { rubroDe } from '@/lib/rubro';

export default function NegocioDashboard() {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState('');

  // Una sola consulta compartida por todas las pantallas del negocio (ver
  // src/lib/business.ts). Antes cada una tenía su clave y /negocio/nuevo
  // invalidaba otra: el panel seguía ofreciendo "Crear mi negocio" y el
  // dueño terminaba con dos.
  const { business, isLoading, error: businessError, refetch: refetchBusiness, isFetching: fetchingBusiness } = useMyBusiness();

  // Pedidos y reservas por responder (028). Misma clave que el globito de la
  // barra inferior, que es la que escucha en vivo.
  const pendientes = usePendingRequestsCount(business?.id);

  // Solo conteos: con head:true PostgREST devuelve el número sin bajar filas.
  // Antes `count: 'exact'` sin head traía además todas las filas (hasta
  // 1000) solo para tirarlas.
  const { data: stats } = useQuery({
    queryKey: ['business_stats', business?.id],
    queryFn: async () => {
      const id = business!.id;
      const [campaigns, reservations, views, unreadMsgs] = await Promise.all([
        supabase.from('campaigns').select('id', { count: 'exact', head: true }).eq('business_id', id),
        supabase.from('reservations').select('id, campaign:campaigns!inner(business_id)', { count: 'exact', head: true })
          .eq('campaign.business_id', id).eq('status', 'confirmed'),
        supabase.from('analytics_events').select('id', { count: 'exact', head: true }).eq('business_id', id).eq('event_type', 'campaign_view'),
        supabase.from('business_messages').select('id', { count: 'exact', head: true }).eq('business_id', id).eq('is_read', false).eq('sender_role', 'user'),
      ]);
      for (const r of [campaigns, reservations, views, unreadMsgs]) if (r.error) throw r.error;
      return {
        campaigns: campaigns.count ?? 0,
        reservations: reservations.count ?? 0,
        views: views.count ?? 0,
        unreadMsgs: unreadMsgs.count ?? 0,
      };
    },
    enabled: !!business,
  });

  // Consumo del plan. Los límites los enforza la base (trigger
  // enforce_campaign_quota); acá solo se muestran para que el negocio
  // entienda qué le da su plan y por qué le conviene mejorarlo.
  const { data: limits } = useQuery({
    queryKey: ['business_limits', business?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_limits', { p_business_id: business!.id });
      if (error) throw error;
      // El tipo vive en src/types/database.ts junto al resto: repetido acá se
      // desincronizó apenas business_limits() devolvió un campo más.
      return data as BusinessLimits;
    },
    enabled: !!business?.id,
  });

  // Pending reservations
  const { data: pendingReservations } = useQuery({
    queryKey: ['pending_reservations', business?.id],
    queryFn: async () => {
      if (!business) return [];
      const campData = await sb(supabase.from('campaigns').select('id, title, price_text').eq('business_id', business.id));
      if (!campData?.length) return [];
      const { data, error } = await supabase.from('reservations')
        .select('*, user:profiles(full_name)')
        .in('campaign_id', campData.map(c => c.id))
        .eq('status', 'confirmed')
        // La columna es reserved_at, no created_at. Con created_at PostgREST
        // devolvía 42703, data quedaba en null y la lista de "Reservas por
        // aprobar" salía SIEMPRE vacía, aunque hubiera reservas.
        .order('reserved_at', { ascending: false }).limit(10);
      if (error) throw error;
      return (data ?? []).map((r: any) => ({ ...r, campaign: campData.find(c => c.id === r.campaign_id) }));
    },
    enabled: !!business,
  });

  /**
   * Confirmar asistencia.
   *
   * Eran dos escrituras sueltas desde el teléfono (UPDATE de la reserva +
   * INSERT del ingreso), sin mirar errores y con el botón siempre activo:
   * dos toques rápidos registraban el ingreso dos veces. Ahora es una sola
   * función en la base (confirm_reservation_attendance, 023) que solo
   * cambia la reserva si sigue 'confirmed' y mete el ingreso en la misma
   * transacción. El importe lo confirma el negocio: price_text es texto
   * libre y adivinar plata de ahí daba cualquier cosa.
   */
  const approveReservation = useMutation({
    mutationFn: async ({ reservationId, amountPerPerson }: { reservationId: string; amountPerPerson: number }) => {
      const { data, error } = await supabase.rpc('confirm_reservation_attendance', {
        p_reservation_id: reservationId,
        p_amount_per_person: amountPerPerson,
      });
      if (error) throw error;
      const res = data as { ok: boolean; error?: string };
      if (!res.ok) throw new Error(res.error ?? 'No se pudo confirmar la asistencia');
    },
    onMutate: () => setActionError(''),
    onSuccess: () => { void exito(); },
    onError: (err: any) => { void hapticError(); setActionError(err?.message ?? 'No se pudo confirmar la asistencia'); },
    // Aun si falló (p. ej. "ya fue procesada") se refresca: la lista vieja
    // es justamente la que hizo que se intentara dos veces.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['pending_reservations'] });
      queryClient.invalidateQueries({ queryKey: ['biz_transactions'] });
      queryClient.invalidateQueries({ queryKey: ['biz_finance_summary'] });
      queryClient.invalidateQueries({ queryKey: ['business_stats'] });
      queryClient.invalidateQueries({ queryKey: ['business_reservations'] });
    },
  });

  const rejectReservation = useMutation({
    mutationFn: async (id: string) => {
      // .select() para enterarse si no cambió nada (RLS o una reserva que ya
      // estaba cerrada): antes el error se descartaba y la tarjeta volvía.
      const rows = await sb(supabase.from('reservations').update({ status: 'cancelled' }).eq('id', id).eq('status', 'confirmed').select('id'));
      if (!rows?.length) throw new Error('La reserva ya no estaba pendiente');
    },
    onMutate: () => setActionError(''),
    onError: (err: any) => { void hapticError(); setActionError(err?.message ?? 'No se pudo rechazar la reserva'); },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['pending_reservations'] });
      queryClient.invalidateQueries({ queryKey: ['business_stats'] });
      queryClient.invalidateQueries({ queryKey: ['business_reservations'] });
    },
  });

  const busyId = approveReservation.isPending
    ? approveReservation.variables?.reservationId
    : rejectReservation.isPending ? rejectReservation.variables : undefined;

  if (isLoading) return <PageSpinner />;

  // Un error al leer el negocio NO quiere decir que no exista. Antes caía en
  // la rama de abajo y ofrecía "Crear mi negocio": así se creaban duplicados.
  if (businessError) {
    return (
      <div className="max-w-lg mx-auto">
        <QueryState
          isLoading={false}
          error={businessError}
          onRetry={() => { void refetchBusiness(); }}
          isRetrying={fetchingBusiness}
        >
          {null}
        </QueryState>
      </div>
    );
  }

  if (!business) {
    return (
      <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[70vh] text-center px-6">
        <p className="text-6xl mb-4">🏪</p>
        <h2 className="text-xl font-display font-bold mb-2">¡Sumá tu negocio a Pintó!</h2>
        <p className="text-muted text-sm mb-8">Creá tu perfil, publicá promos y conectá con gente que quiere pasarla bien 🎉</p>
        <Link href="/negocio/nuevo" className="w-full py-3.5 bg-accent-500 text-white rounded-xl font-semibold shadow-md text-center text-lg">
          🚀 Crear mi negocio
        </Link>
        <button onClick={() => { void queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY }); }}
          className="mt-3 min-h-[44px] px-4 text-faint text-xs">¿Ya lo creaste? Reintentar</button>
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto pb-20">
      {/* Header */}
      <header className="px-4 pt-6 pb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-faint">{(business.category as any)?.icon} {(business.category as any)?.name}</p>
          <h1 className="text-xl font-display font-bold">{business.name} ✨</h1>
        </div>
        {/* La barra de abajo del negocio no tiene "Perfil": sin esto no había
            cómo llegar a la cuenta ni a "Cerrar sesión". */}
        <Link href="/perfil" aria-label="Mi cuenta"
          className="-mr-2 shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-muted hover:text-ink">
          <UserCircle size={26} aria-hidden />
        </Link>
      </header>

      {/*
        Estado del negocio.

        Desde 020 ya no hay 'pending': el negocio se publica al instante. Lo
        que queda acá es lo excepcional — que se haya ocultado por denuncias.
        Antes esto explicaba una espera que podía durar días y que dependía
        de que una persona se acordara de entrar al panel.
      */}
      {business.status !== 'active' && (
        <div className="mx-4 mb-3 rounded-2xl border border-yellow-200 bg-yellow-50 dark:bg-yellow-500/15 dark:border-yellow-500/30 p-3">
          <p className="text-sm font-bold text-yellow-800 dark:text-yellow-200">
            {business.status === 'suspended' ? '⛔ Tu negocio está oculto' : '❌ Tu negocio fue rechazado'}
          </p>
          <p className="text-xs text-yellow-700 dark:text-yellow-300 mt-0.5">
            {business.status === 'suspended'
              ? 'Recibimos varias denuncias y lo pausamos mientras las revisamos. Si creés que es un error, escribinos a soporte@pinto.app.'
              : 'Escribinos a soporte@pinto.app para revisar tu caso.'}
          </p>
        </div>
      )}

      {/*
        Visibilidad y verificación (024): el negocio paga para aparecer.
        Prueba de 30 días → plan pago. Sin pago, 3 días de gracia y se oculta
        solo. El dueño tiene que verlo ANTES de que sus clientes dejen de
        encontrarlo, no enterarse por ellos.
      */}
      {business.status === 'active' && <EstadoVisibilidad businessId={business.id} verified={business.is_verified} />}

      {pendientes > 0 && (
        <Link
          href="/negocio/pedidos/"
          className="mx-4 mb-3 flex items-center gap-3 min-h-[60px] rounded-2xl bg-brand-500 text-white p-3.5 shadow-md shadow-brand-500/30 active:scale-[0.99] transition"
        >
          <span className="text-2xl animate-ring" aria-hidden>🛎️</span>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold">
              {pendientes === 1 ? 'Tenés 1 pedido o reserva por responder' : `Tenés ${pendientes} pedidos o reservas por responder`}
            </p>
            <p className="text-xs text-white/85">Contestá rápido: es gente que Pintó te trae.</p>
          </div>
          <span className="text-lg" aria-hidden>›</span>
        </Link>
      )}

      <LoQueTeTrajo businessId={business.id} />

      <div className="px-4 pb-4">
        <NegocioHub businessId={business.id} rubro={rubroDe(business)} badges={{ pedidos: pendientes, reservas: stats?.reservations ?? 0 }} />
      </div>

      {/*
        Beneficio Plus (030). null = la columna existe y está vacía; sin
        030 la columna no viene (undefined) y no se ofrece nada.
      */}
      {(business as typeof business & BusinessPlusCols).plus_perk === null && (
        <Link
          href="/negocio/ajustes/#beneficio-plus"
          className="mx-4 mb-4 flex items-center gap-3 min-h-[56px] rounded-2xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-3 active:scale-[0.99] transition"
        >
          <span className="text-xl" aria-hidden>⭐</span>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-ink">Sumá un beneficio Plus</p>
            <p className="text-xs text-muted">Atraé a los clientes Pintó Plus: los que más salen.</p>
          </div>
          <span className="text-lg text-amber-600" aria-hidden>›</span>
        </Link>
      )}

      {/* Stats */}
      <div className="grid grid-cols-4 gap-2 px-4 pb-4">
        <div className="bg-surface rounded-2xl border border-line p-2.5 text-center shadow-sm">
          <p className="text-lg mb-0.5">👀</p>
          <p className="text-base font-black">{stats?.views ?? 0}</p>
          <p className="text-[0.5rem] text-faint font-bold uppercase">Vistas</p>
        </div>
        <div className="bg-surface rounded-2xl border border-line p-2.5 text-center shadow-sm">
          <p className="text-lg mb-0.5">🙋</p>
          <p className="text-base font-black">{stats?.reservations ?? 0}</p>
          <p className="text-[0.5rem] text-faint font-bold uppercase">Reservas</p>
        </div>
        <div className="bg-surface rounded-2xl border border-line p-2.5 text-center shadow-sm">
          <p className="text-lg mb-0.5">📢</p>
          <p className="text-base font-black">{stats?.campaigns ?? 0}</p>
          <p className="text-[0.5rem] text-faint font-bold uppercase">Promos</p>
        </div>
        <Link href="/negocio/mensajes" className="bg-surface rounded-2xl border border-line p-2.5 text-center shadow-sm relative">
          <p className="text-lg mb-0.5">💬</p>
          <p className="text-base font-black">{stats?.unreadMsgs ?? 0}</p>
          <p className="text-[0.5rem] text-faint font-bold uppercase">Mensajes</p>
          {(stats?.unreadMsgs ?? 0) > 0 && <span className="absolute top-1 right-1 w-2.5 h-2.5 bg-red-500 rounded-full" />}
        </Link>
      </div>

      {/* Plan y consumo */}
      {limits && (
        <div className="px-4 pb-4">
          <div className="bg-surface rounded-2xl border border-line shadow-sm p-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <p className="text-[0.6rem] text-faint font-bold uppercase tracking-wide">Tu plan</p>
                <p className="font-display font-bold text-sm">{limits.plan.name}</p>
              </div>
              {limits.plan.slug === 'free' && (
                <Link href="/negocio/plan"
                  className="text-xs font-bold px-3 py-1.5 rounded-full bg-gradient-to-r from-brand-500 to-accent-500 text-white shadow-sm">
                  Mejorar
                </Link>
              )}
            </div>

            <QuotaBar
              label="Promos activas"
              used={limits.campaigns.used}
              max={limits.campaigns.max}
            />
            <div className="h-2" />
            <QuotaBar
              label="Destacadas"
              used={limits.featured.used}
              max={limits.featured.max}
            />

            {!limits.can_create && (
              <p className="text-[0.7rem] text-yellow-700 bg-yellow-50 rounded-lg px-2.5 py-1.5 mt-3">
                Llegaste al tope. Pausá una promo o mejorá el plan para publicar más.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Lector de QR para validar reservas en el mostrador */}
      <div className="px-4 pb-4">
        {/* Finanzas salió de la barra inferior (cuatro pestañas, no cinco):
            su lugar natural es el panel, que es de donde se mira el negocio. */}
        <Link
          href="/negocio/finanzas"
          className="flex items-center justify-between gap-2 w-full min-h-[52px] px-4 py-3 bg-surface border border-line rounded-2xl shadow-sm mb-3"
        >
          <span className="flex items-center gap-2 text-sm font-medium text-ink">💰 Finanzas</span>
          <span className="text-xs text-faint">Ver ›</span>
        </Link>

        <Link href="/negocio/checkin"
          className="flex items-center gap-3 p-3.5 bg-gradient-to-br from-accent-500 to-brand-500 text-white rounded-2xl shadow-md active:scale-[0.98] transition">
          <span className="text-2xl">📷</span>
          <div className="flex-1">
            <p className="font-bold text-sm">Validar reserva</p>
            <p className="text-[0.65rem] text-white/80">Escaneá el QR del cliente o cargá su código</p>
          </div>
          <span className="text-lg">›</span>
        </Link>
      </div>

      {/* Pending Reservations */}
      <div className="px-4 pb-4">
        <h2 className="font-display font-bold text-sm mb-2">🔔 Reservas por aprobar</h2>
        {actionError && (
          <p role="alert" className="text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2 mb-2 break-words">⚠️ {actionError}</p>
        )}
        {!pendingReservations?.length ? (
          <div className="text-center py-8 bg-canvas/50 rounded-2xl border border-dashed border-line-strong">
            <p className="text-3xl mb-1">✅</p>
            <p className="text-sm text-faint">Todo al día, no hay reservas pendientes</p>
          </div>
        ) : (
          <div className="space-y-2">
            {pendingReservations.map((r: any) => (
              <PendingReservationCard
                key={r.id}
                reservation={r}
                busy={busyId === r.id}
                disabled={approveReservation.isPending || rejectReservation.isPending}
                onApprove={(amountPerPerson) => approveReservation.mutate({ reservationId: r.id, amountPerPerson })}
                onReject={() => {
                  void aviso();
                  if (confirm(`¿Rechazar la reserva de ${r.user?.full_name ?? 'este cliente'}? Se le cancela y no se puede deshacer.`)) {
                    rejectReservation.mutate(r.id);
                  }
                }}
              />
            ))}
          </div>
        )}
      </div>

      {/* Quick Tips */}
      <div className="px-4">
        <div className="bg-gradient-to-br from-accent-50 to-brand-50 rounded-2xl p-4 border border-accent-100">
          <p className="text-sm font-bold mb-1">💡 Tip del día</p>
          <p className="text-xs text-muted">Cuando un cliente reserva y paga, aprobalo acá arriba y el ingreso se registra automáticamente en 💰 Finanzas.</p>
        </div>
      </div>
    </div>
  );
}

/**
 * Tarjeta de reserva pendiente con el importe editable.
 * price_text es texto libre ("2x1", "$1.500", "Gratis"), así que derivar
 * plata de ahí automáticamente era adivinar. Se propone el valor parseado
 * y el negocio lo confirma o lo corrige antes de registrar el ingreso.
 */
function PendingReservationCard({
  reservation: r,
  busy,
  disabled,
  onApprove,
  onReject,
}: {
  reservation: any;
  busy: boolean;
  disabled: boolean;
  onApprove: (amountPerPerson: number) => void;
  onReject: () => void;
}) {
  const suggested = parseMoney(r.campaign?.price_text) ?? 0;
  const [amount, setAmount] = useState(suggested > 0 ? String(suggested) : '');

  const parsed = parseMoney(amount) ?? 0;
  const total = parsed * (r.party_size ?? 1);

  return (
    <div className="bg-surface rounded-2xl border border-line shadow-sm p-3">
      <div className="flex items-start justify-between mb-2">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-bold truncate">🧑 {r.user?.full_name ?? 'Usuario'}</p>
          <p className="text-[0.65rem] text-faint">
            🎫 {r.campaign?.title ?? 'Campaña'} · 👥 {r.party_size} pers.
          </p>
          {r.campaign?.price_text && (
            <p className="text-[0.6rem] text-faint mt-0.5">Precio publicado: {r.campaign.price_text}</p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 mb-2">
        <label className="text-[0.65rem] text-muted shrink-0">$ por persona</label>
        <input
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={e => setAmount(e.target.value)}
          placeholder="0"
          aria-label="Importe por persona"
          className="flex-1 min-w-0 px-2.5 py-2 rounded-lg border border-line-strong text-xs outline-none focus:border-accent-400"
        />
        {total > 0 && (
          <span className="text-[0.65rem] font-bold text-green-600 shrink-0">{formatMoney(total)}</span>
        )}
      </div>

      <div className="flex gap-2">
        <button
          onClick={() => onApprove(parsed)}
          disabled={disabled}
          className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 py-2 bg-green-500 text-white rounded-xl text-xs font-bold active:scale-95 transition disabled:opacity-50"
        >
          <CheckCircle size={14} /> {busy ? 'Confirmando...' : 'Confirmar asistencia'}
        </button>
        <button
          onClick={onReject}
          disabled={disabled}
          aria-label="Rechazar reserva"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center gap-1.5 px-4 py-2 bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300 rounded-xl text-xs font-bold active:scale-95 transition disabled:opacity-50"
        >
          <XCircle size={14} />
        </button>
      </div>
    </div>
  );
}

/** Barra de consumo de un cupo del plan. `max` null = ilimitado. */
function QuotaBar({ label, used, max }: { label: string; used: number; max: number | null }) {
  const pct = max ? Math.min(100, (used / max) * 100) : 0;
  const full = max !== null && used >= max;
  return (
    <div>
      <div className="flex items-center justify-between text-[0.65rem] mb-1">
        <span className="text-muted">{label}</span>
        <span className={`font-bold ${full ? 'text-yellow-600' : 'text-muted'}`}>
          {used}{max === null ? ' · ilimitadas' : ` / ${max}`}
        </span>
      </div>
      {max !== null && (
        <div className="w-full bg-subtle rounded-full h-1.5">
          <div
            className={`h-1.5 rounded-full transition-all ${full ? 'bg-yellow-400' : 'bg-accent-500'}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}


interface Listing {
  visible: boolean; listed_until: string | null; in_trial: boolean;
  trial_ends_at: string | null; paid: boolean; suspended: boolean;
}

/** Tarjeta de estado: visible / en prueba / en gracia / oculto por falta de pago. */
function EstadoVisibilidad({ businessId, verified }: { businessId: string; verified: boolean }) {
  const { data } = useQuery({
    queryKey: ['negocio', 'listing', businessId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_listing_status', { p_business_id: businessId });
      if (error) throw error;
      return data as Listing;
    },
    staleTime: 60_000,
  });
  if (!data || (data.paid && verified && data.visible)) return null;

  const dias = (iso: string | null) =>
    iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000)) : 0;

  let tono = 'border-line bg-surface';
  let titulo = 'Verificá tu negocio con un plan';
  let texto = 'Sello de verificado, más promos activas y destacadas en la portada.';

  if (!data.visible) {
    tono = 'border-red-200 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10';
    titulo = '🔒 Tu negocio no se está mostrando';
    texto = 'Tus clientes no te encuentran. Elegí un plan y volvés a aparecer al instante.';
  } else if (data.in_trial) {
    const d = dias(data.trial_ends_at);
    tono = d <= 3 ? 'border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10' : tono;
    titulo = d <= 1 ? '⏰ Tu prueba gratis termina mañana' : `🎁 Prueba gratis: te quedan ${d} días`;
    texto = 'Para seguir apareciendo después, elegí un plan. Incluye el sello de verificado.';
  } else if (!data.paid) {
    tono = 'border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10';
    titulo = `⏰ En ${dias(data.listed_until)} días tu negocio deja de aparecer`;
    texto = 'No pudimos cobrar tu plan. Revisá tu medio de pago o elegí uno nuevo.';
  }

  return (
    <Link href="/negocio/plan/"
      className={`mx-4 mb-3 flex items-center gap-3 min-h-[56px] rounded-2xl border p-3.5 shadow-sm active:scale-[0.99] transition ${tono}`}>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold text-ink">{titulo}</p>
        <p className="text-xs text-muted">{texto}</p>
      </div>
      <span className="text-brand-500 text-lg" aria-hidden>›</span>
    </Link>
  );
}

/**
 * "Este mes Pintó te trajo N personas", arriba del panel.
 *
 * Es lo primero que el dueño tiene que ver cada vez que entra: lo que le da
 * Pintó a cambio de la mensualidad. Comparte clave con /negocio/resultados,
 * así que al tocar la tarjeta el número ya está.
 */
function LoQueTeTrajo({ businessId }: { businessId: string }) {
  const rango = useMemo(() => rangoEsteMes(), []);
  const { data, isLoading, error } = useValueReport(businessId, rango);
  // Sin 028 o sin red, la tarjeta no aparece: el panel no se rompe por esto.
  if (error) return null;

  const n = data?.people ?? 0;
  return (
    <Link
      href="/negocio/resultados/"
      className="mx-4 mb-3 flex items-center gap-3 min-h-[72px] rounded-2xl border border-green-200 dark:border-green-500/30 bg-gradient-to-br from-green-50 to-accent-50 dark:from-green-500/10 dark:to-accent-500/10 p-3.5 shadow-sm active:scale-[0.99] transition"
    >
      {isLoading ? (
        <div className="flex-1 space-y-1.5" aria-busy="true">
          <div className="skeleton h-4 w-3/4" />
          <div className="skeleton h-3 w-1/2" />
        </div>
      ) : (
        <>
          <span className="font-display font-black text-3xl text-green-700 dark:text-green-300 tabular-nums min-w-[2.5rem] text-center">{n}</span>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-ink">
              {n === 0 ? 'Este mes todavía no hay visitas por Pintó' : `Este mes Pintó te trajo ${n} ${n === 1 ? 'persona' : 'personas'}`}
            </p>
            <p className="text-xs text-muted">
              {n === 0
                ? `${data?.profile_views ?? 0} vieron tu perfil. Mirá cómo traer más gente.`
                : `${data?.new_people ?? 0} ${data?.new_people === 1 ? 'nueva' : 'nuevas'} · Ver tus resultados`}
            </p>
          </div>
        </>
      )}
      <span className="text-brand-500 text-lg" aria-hidden>›</span>
    </Link>
  );
}
