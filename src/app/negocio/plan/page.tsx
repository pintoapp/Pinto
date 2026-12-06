'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Check, CreditCard, EyeOff, Hourglass, ShieldAlert, Sparkles, TrendingUp, Wallet } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { sbList } from '@/lib/sb';
import { useMyBusiness } from '@/lib/business';
import { formatMoney } from '@/lib/money';
import { plataRedonda, rangoUltimos, useValueReport } from '@/lib/negocioPedidos';
import { exito, error as hapticError, golpe } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { LinksLegales } from '@/components/shared/LinksLegales';
import { Banner, BusinessGate, ConfirmSheet, PageHeader, errMsg, fechaLarga, invokeFn } from '@/components/business/kit';

/**
 * Mi plan: lo que el negocio paga para estar en Pintó.
 *
 * El modelo (024): 30 días de prueba al crear el negocio; después hace
 * falta un plan pago al día para seguir visible. Si el pago se corta hay 3
 * días de gracia y después el negocio deja de aparecer para el público
 * (quien ya le compró o le escribió lo sigue viendo). Al volver a pagar
 * reaparece en el acto.
 *
 * Esta pantalla antes tenía un botón que abría un mail a soporte: no había
 * cobro. Ahora la suscripción es de Mercado Pago (preapproval) y lo que se
 * muestra arriba de todo es lo que al dueño le importa: ¿me ven o no me ven?
 */

interface ListingStatus {
  visible: boolean;
  listed_until: string | null;
  in_trial: boolean;
  trial_ends_at: string | null;
  paid: boolean;
  suspended: boolean;
}

interface PricingPlan {
  id: string;
  name: string;
  slug: 'free' | 'starter' | 'pro' | string;
  price_monthly: number;
  max_campaigns: number | null;
  max_featured: number | null;
  features: Record<string, unknown> | null;
}

interface Subscription {
  id: string;
  status: string;
  starts_at: string;
  ends_at: string | null;
  mp_preapproval_id: string | null;
  plan: { slug: string; name: string; price_monthly: number } | null;
}

/** Lo que da cada plan, armado desde la fila: si cambian los topes en la base, cambia el texto. */
function beneficios(p: PricingPlan): string[] {
  const f = p.features ?? {};
  const out = [
    'Visible para todo Pintó todo el mes',
    'Sello de Verificado junto a tu nombre',
    'Productos ilimitados en tu catálogo',
    `${p.max_campaigns ?? 'Promos'} promos activas a la vez`,
  ];
  if (p.max_featured) out.push(`${p.max_featured} promos destacadas en la portada`);
  if (typeof f.tiers === 'number' && f.tiers > 1) out.push(`Hasta ${f.tiers} escalones de descuento por promo`);
  if (f.loyalty) out.push('Programa de fidelidad');
  if (f.analytics) out.push('Métricas de tus promos');
  if (f.priority_support) out.push('Soporte prioritario');
  return out;
}

function diasHasta(iso: string | null): number {
  if (!iso) return 0;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));
}

function PlanInner() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const bid = business?.id;

  const [waitingMp, setWaitingMp] = useState(false);
  const [actionError, setActionError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [switchTo, setSwitchTo] = useState<PricingPlan | null>(null);

  // Vuelta de Mercado Pago. Se saca de la URL para que no reaparezca.
  useEffect(() => {
    if (params.get('estado') !== 'listo') return;
    setWaitingMp(true);
    void exito();
    router.replace('/negocio/plan/');
  }, [params, router]);

  const listingQ = useQuery({
    queryKey: ['business_listing_status', bid],
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc('business_listing_status', { p_business_id: bid! });
      if (e) throw e;
      return data as ListingStatus;
    },
    enabled: !!bid,
    // Recién vuelto de Mercado Pago, el webhook tarda unos segundos: se
    // pregunta seguido hasta que el pago aparezca, así el cartel cambia solo.
    refetchInterval: (q) => (waitingMp && !q.state.data?.paid ? 6_000 : false),
  });

  const plansQ = useQuery({
    queryKey: ['pricing_plans'],
    queryFn: () => sbList<PricingPlan>(
      supabase.from('pricing_plans').select('*').eq('is_active', true).order('price_monthly')),
    staleTime: 10 * 60_000,
  });

  const subsQ = useQuery({
    queryKey: ['business_subscriptions', bid, listingQ.data?.paid],
    // Sin el tipo de la base, PostgREST infiere el embed como array; es
    // muchos-a-uno (plan_id), así que llega un objeto.
    queryFn: async () => (await sbList(
      supabase.from('business_subscriptions')
        .select('id, status, starts_at, ends_at, mp_preapproval_id, plan:pricing_plans(slug, name, price_monthly)')
        .eq('business_id', bid!)
        .order('starts_at', { ascending: false })
        .limit(5))) as unknown as Subscription[],
    enabled: !!bid,
  });

  const listing = listingQ.data;
  const subs = subsQ.data ?? [];
  // La suscripción que se renueva sola: es la única que se puede cancelar.
  const recurring = subs.find((s) => s.status === 'active' && s.mp_preapproval_id && Number(s.plan?.price_monthly ?? 0) > 0);
  // Cancelada pero todavía pagada: sigue valiendo hasta ends_at.
  const cancelledRunning = !recurring
    ? subs.find((s) => s.status === 'cancelled' && s.ends_at && new Date(s.ends_at) > new Date())
    : undefined;
  const currentSlug = listing?.paid ? (recurring?.plan?.slug ?? cancelledRunning?.plan?.slug ?? null) : null;

  useEffect(() => {
    if (waitingMp && listing?.paid) void exito();
  }, [waitingMp, listing?.paid]);

  const subscribe = useMutation({
    mutationFn: async (plan: PricingPlan) => {
      const { url } = await invokeFn<{ url: string }>('checkout', { action: 'business_plan', business_id: bid!, plan: plan.slug });
      if (!url) throw new Error('Mercado Pago no devolvió el enlace de pago');
      return url;
    },
    onMutate: () => { void golpe(); setActionError(''); },
    onSuccess: (url) => { window.location.href = url; },
    onError: (e) => { void hapticError(); setActionError(errMsg(e, 'No se pudo iniciar el pago')); setSwitchTo(null); },
  });

  const cancel = useMutation({
    mutationFn: async () => {
      await invokeFn<{ ok: boolean }>('checkout', { action: 'cancel_subscription', kind: 'business_plan', business_id: bid! });
    },
    onMutate: () => setActionError(''),
    onSuccess: () => { void exito(); setConfirmCancel(false); },
    onError: (e) => { void hapticError(); setActionError(errMsg(e, 'No se pudo cancelar')); setConfirmCancel(false); },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['business_subscriptions', bid] });
      void queryClient.invalidateQueries({ queryKey: ['business_listing_status', bid] });
      void queryClient.invalidateQueries({ queryKey: ['business_limits', bid] });
    },
  });

  const paidPlans = (plansQ.data ?? []).filter((p) => Number(p.price_monthly) > 0);

  const choose = (p: PricingPlan) => {
    // Al cambiar de plan, el webhook de MP cancela la suscripción vieja en
    // cuanto se confirma la nueva (mp-webhook, onPreapproval): no se pagan
    // las dos. Igual se confirma antes de mandar a Mercado Pago.
    if (recurring && recurring.plan?.slug !== p.slug) { setSwitchTo(p); return; }
    subscribe.mutate(p);
  };

  return (
    <div className="max-w-lg mx-auto pb-[calc(5rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader title="Mi plan" subtitle="Lo que te mantiene visible en Pintó" />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
      >
        <div className="px-4 space-y-4">
          {waitingMp && (
            listing?.paid ? (
              <Banner tone="ok" title="¡Pago confirmado!" onClose={() => setWaitingMp(false)}>
                Tu negocio ya está verificado y visible para todo Pintó.
              </Banner>
            ) : (
              <Banner tone="info" title="Estamos esperando a Mercado Pago" onClose={() => setWaitingMp(false)}>
                En cuanto Mercado Pago confirme el pago, tu negocio queda verificado. Suele tardar menos de un minuto; esta pantalla se actualiza sola.
              </Banner>
            )
          )}
          {actionError && <Banner tone="error" onClose={() => setActionError('')}>{actionError}</Banner>}

          {/* Estado */}
          {listingQ.isLoading ? (
            <div className="skeleton h-32 rounded-3xl" aria-busy="true" />
          ) : listingQ.error ? (
            <Banner tone="error" title="No pudimos ver el estado de tu negocio">
              <button onClick={() => { void listingQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
            </Banner>
          ) : listing ? (
            <StatusCard
              listing={listing}
              planName={recurring?.plan?.name ?? cancelledRunning?.plan?.name ?? null}
              cancelledUntil={cancelledRunning?.ends_at ?? null}
              onReactivate={() => document.getElementById('planes')?.scrollIntoView({ behavior: 'smooth' })}
            />
          ) : null}

          {bid && <LoQuePagas businessId={bid} />}

          {/* Cómo funciona */}
          <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm">
            <h2 className="font-display font-bold text-ink">Cómo funciona</h2>
            <ol className="mt-2 space-y-2 text-sm text-ink-soft">
              <li><strong className="text-ink">30 días gratis</strong> desde que creaste tu negocio, con todo funcionando.</li>
              <li>Después, con un <strong className="text-ink">plan mensual</strong> seguís visible y tenés el sello de Verificado.</li>
              <li>Si un pago no entra, tenés <strong className="text-ink">3 días de gracia</strong>. Pasado eso, tu negocio deja de aparecer para gente nueva (los clientes que ya reservaron o te escribieron te siguen viendo).</li>
              <li>Pagás y <strong className="text-ink">volvés a aparecer al instante</strong>.</li>
            </ol>
          </section>

          {/* Planes */}
          <section id="planes" className="space-y-3 scroll-mt-20">
            <h2 className="font-display font-bold text-ink px-1">Planes</h2>
            {plansQ.isLoading ? (
              <div className="space-y-3"><div className="skeleton h-56 rounded-3xl" /><div className="skeleton h-56 rounded-3xl" /></div>
            ) : plansQ.error ? (
              <Banner tone="error" title="No pudimos cargar los planes">
                <button onClick={() => { void plansQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
              </Banner>
            ) : (
              paidPlans.map((p) => {
                const isCurrent = currentSlug === p.slug;
                const highlight = p.slug === 'starter' && !currentSlug;
                const busy = subscribe.isPending && subscribe.variables?.slug === p.slug;
                return (
                  <article
                    key={p.id}
                    className={`rounded-3xl border p-5 ${
                      isCurrent ? 'border-green-300 bg-green-50/60 dark:bg-green-500/10 dark:border-green-500/30'
                        : highlight ? 'border-brand-300 bg-surface shadow-md'
                          : 'border-line bg-surface shadow-sm'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-display font-bold text-lg text-ink">{p.name}</h3>
                          {highlight && <span className="text-[0.6rem] font-bold px-2 py-0.5 rounded-full bg-brand-500 text-white">RECOMENDADO</span>}
                        </div>
                        <p className="mt-0.5">
                          <span className="font-display font-black text-2xl text-ink">{formatMoney(Number(p.price_monthly))}</span>
                          <span className="text-xs text-faint"> /mes</span>
                        </p>
                      </div>
                      {isCurrent && (
                        <span className="inline-flex items-center gap-1 text-[0.65rem] font-bold px-2.5 py-1 rounded-full bg-green-600 text-white">
                          <BadgeCheck size={12} /> TU PLAN
                        </span>
                      )}
                    </div>
                    <ul className="mt-3 space-y-1.5">
                      {beneficios(p).map((b) => (
                        <li key={b} className="flex items-start gap-2 text-sm text-ink-soft">
                          <Check size={16} className="text-green-500 mt-0.5 shrink-0" /> {b}
                        </li>
                      ))}
                    </ul>
                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => choose(p)}
                        disabled={subscribe.isPending}
                        className="mt-4 w-full min-h-[52px] flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-brand-500 to-accent-500 text-white font-bold shadow-md active:scale-[0.98] transition disabled:opacity-60"
                      >
                        <Sparkles size={18} />
                        {busy ? 'Abriendo Mercado Pago…' : recurring ? `Pasarme a ${p.name}` : listing && !listing.visible ? `Reactivar con ${p.name}` : `Suscribirme a ${p.name}`}
                      </button>
                    )}
                    {isCurrent && recurring && (
                      <button
                        type="button"
                        onClick={() => setConfirmCancel(true)}
                        className="mt-4 w-full min-h-[44px] rounded-xl border border-line-strong text-sm font-semibold text-muted"
                      >
                        Cancelar suscripción
                      </button>
                    )}
                  </article>
                );
              })
            )}
          </section>

          {/* Medios de pago */}
          <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm space-y-3">
            <h2 className="font-display font-bold text-ink">Cómo se paga</h2>
            <div className="flex items-start gap-3 text-sm">
              <CreditCard size={18} className="text-brand-500 shrink-0 mt-0.5" />
              <p className="text-ink-soft">Con <strong className="text-ink">tarjeta de crédito</strong>: se debita sola todos los meses.</p>
            </div>
            <div className="flex items-start gap-3 text-sm">
              <Wallet size={18} className="text-brand-500 shrink-0 mt-0.5" />
              <p className="text-ink-soft">Con <strong className="text-ink">dinero en cuenta de Mercado Pago</strong>.</p>
            </div>
            <p className="text-xs text-muted">
              La tarjeta de débito depende de tu banco: Mercado Pago te muestra si la acepta al pagar.
              Cancelás cuando quieras, sin permanencia.
            </p>
          </section>
        </div>
      </BusinessGate>

      <LinksLegales className="px-4 pt-6" />

      <ConfirmSheet
        open={confirmCancel}
        title="¿Cancelar tu suscripción?"
        confirmLabel="Sí, cancelar"
        danger
        busy={cancel.isPending}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() => cancel.mutate()}
      >
        <p>No se te cobra más. Lo que ya pagaste sigue valiendo: tu negocio queda visible y verificado hasta el final del mes pagado.</p>
        <p>Después tenés 3 días de gracia y, si no volvés a suscribirte, dejás de aparecer para gente nueva.</p>
        <p className="text-muted">Podés volver a suscribirte cuando quieras y reaparecés al instante.</p>
      </ConfirmSheet>

      <ConfirmSheet
        open={!!switchTo}
        title={`¿Pasarte a ${switchTo?.name ?? ''}?`}
        confirmLabel="Ir a Mercado Pago"
        busy={subscribe.isPending}
        onCancel={() => setSwitchTo(null)}
        onConfirm={() => { if (switchTo) subscribe.mutate(switchTo); }}
      >
        <p>Te mandamos a Mercado Pago para suscribirte a {switchTo?.name}.</p>
        <p className="font-semibold">Cuando se confirme el pago, cancelamos {recurring?.plan?.name} solos: no vas a pagar los dos.</p>
      </ConfirmSheet>
    </div>
  );
}

function StatusCard({
  listing: l,
  planName,
  cancelledUntil,
  onReactivate,
}: {
  listing: ListingStatus;
  planName: string | null;
  cancelledUntil: string | null;
  onReactivate: () => void;
}) {
  if (l.suspended) {
    return (
      <section className="rounded-3xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 p-5">
        <ShieldAlert className="text-red-500" size={28} />
        <h2 className="font-display font-bold text-lg text-ink mt-2">Tu negocio está pausado</h2>
        <p className="text-sm text-ink-soft mt-1">Recibimos denuncias y lo estamos revisando. Si creés que es un error, escribinos a soporte@pinto.app.</p>
      </section>
    );
  }

  if (!l.visible) {
    return (
      <section className="rounded-3xl bg-ink text-canvas p-5 shadow-lg">
        <EyeOff size={28} className="opacity-80" />
        <h2 className="font-display font-bold text-xl mt-2">Tus clientes no te encuentran</h2>
        <p className="text-sm opacity-80 mt-1">
          Tu negocio no aparece en Inicio, Explorar ni el mapa. Elegí un plan y volvés a estar visible en el acto.
        </p>
        <button
          type="button"
          onClick={onReactivate}
          className="mt-4 w-full min-h-[52px] rounded-2xl bg-brand-500 text-white font-bold active:scale-[0.98] transition"
        >
          Reactivar mi negocio
        </button>
      </section>
    );
  }

  if (l.paid) {
    return (
      <section className="rounded-3xl border border-green-200 dark:border-green-500/30 bg-green-50 dark:bg-green-500/10 p-5">
        <div className="flex items-center gap-2">
          <BadgeCheck className="text-green-600" size={28} />
          <h2 className="font-display font-bold text-lg text-ink">Visible y verificado</h2>
        </div>
        <p className="text-sm text-ink-soft mt-1">
          {planName ? `Plan ${planName}. ` : ''}
          {cancelledUntil
            ? `Cancelaste la renovación: seguís visible hasta el ${fechaLarga(cancelledUntil)}.`
            : 'Se renueva solo cada mes con Mercado Pago.'}
        </p>
      </section>
    );
  }

  if (l.in_trial) {
    const d = diasHasta(l.trial_ends_at);
    return (
      <section className="rounded-3xl bg-gradient-to-br from-accent-500 to-brand-500 text-white p-5 shadow-lg">
        <p className="text-xs font-bold uppercase opacity-80">Prueba gratis</p>
        <h2 className="font-display font-bold text-2xl mt-1">{d === 1 ? 'Te queda 1 día' : `Te quedan ${d} días`}</h2>
        <p className="text-sm opacity-90 mt-1">
          Hasta el {fechaLarga(l.trial_ends_at)} estás visible con todo. Suscribite antes para no desaparecer ni un día.
        </p>
        <div className="mt-3 h-2 rounded-full bg-white/25 overflow-hidden">
          <div className="h-full bg-white rounded-full" style={{ width: `${Math.max(4, Math.min(100, (d / 30) * 100))}%` }} />
        </div>
      </section>
    );
  }

  // Visible, sin plan y sin prueba: está en los 3 días de gracia.
  return (
    <section className="rounded-3xl border border-yellow-300 dark:border-yellow-500/30 bg-yellow-50 dark:bg-yellow-500/10 p-5">
      <Hourglass className="text-yellow-600" size={28} />
      <h2 className="font-display font-bold text-lg text-ink mt-2">Tu plan se venció</h2>
      <p className="text-sm text-ink-soft mt-1">
        Seguís visible hasta el {fechaLarga(l.listed_until)}. Después dejás de aparecer para gente nueva.
      </p>
      <button
        type="button"
        onClick={onReactivate}
        className="mt-4 w-full min-h-[48px] rounded-2xl bg-brand-500 text-white font-bold active:scale-[0.98] transition"
      >
        Pagar y seguir visible
      </button>
    </section>
  );
}

/**
 * "En los últimos 30 días Pintó te trajo N personas", junto a los planes.
 *
 * Es la pantalla donde el dueño decide si paga: tiene que ver lo que está
 * pagando, no solo el precio. Sin visitas todavía no se muestra nada (un
 * cero acá no ayuda a nadie a decidir); el detalle está en Resultados.
 */
function LoQuePagas({ businessId }: { businessId: string }) {
  const rango = useMemo(() => rangoUltimos(30), []);
  const { data } = useValueReport(businessId, rango);
  if (!data || data.people <= 0) return null;

  const est = data.estimated_revenue;
  return (
    <Link
      href="/negocio/resultados/"
      className="flex items-center gap-3 rounded-3xl border border-green-200 dark:border-green-500/30 bg-green-50 dark:bg-green-500/10 p-4 active:scale-[0.99] transition"
    >
      <span className="w-10 h-10 rounded-xl bg-green-600 text-white flex items-center justify-center shrink-0">
        <TrendingUp size={20} />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold text-ink">
          En los últimos 30 días Pintó te trajo {data.people} {data.people === 1 ? 'persona' : 'personas'}
        </p>
        <p className="text-xs text-ink-soft">
          {data.new_people} {data.new_people === 1 ? 'nueva' : 'nuevas'}
          {est != null && est > 0 ? ` · te dejaron aprox. ${plataRedonda(est)}` : ''}
          {' · '}Ver detalle
        </p>
      </div>
      <span className="text-green-700 dark:text-green-300 text-lg" aria-hidden>›</span>
    </Link>
  );
}

export default function PlanNegocioPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <PlanInner />
    </Suspense>
  );
}
