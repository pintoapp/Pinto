'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, BadgeCheck, Star, Timer, Stamp, ArrowUpToLine, PiggyBank, Check, ChevronRight,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { formatMoney } from '@/lib/money';
import { iniciarCheckout } from '@/lib/checkout';
import { rutaLogin } from '@/lib/volver';
import { golpe, exito, error as hapticError } from '@/lib/haptics';
import {
  usePlusProgram, useMyPlusCard, useMyPlusSummary, usePlusBusinesses, ahorroDelMes, formatoMinutos,
  type PlusBusiness, type PlusProgram,
} from '@/lib/plus';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { BottomSheet } from '@/components/social/BottomSheet';
import { LogoNegocio } from '@/components/social/PostCard';
import { TarjetaPlus } from '@/components/plus/TarjetaPlus';
import { LinksLegales } from '@/components/shared/LinksLegales';

/**
 * Pintó Plus: el club de beneficios de las personas (030).
 *
 * Tres estados:
 *   - Todavía no lanzado (faltan locales con beneficio): se muestra lo que
 *     trae, cuántos locales faltan y la lista de espera.
 *   - Lanzado y no sos Plus: los locales con beneficio, el precio y la
 *     prueba gratis (solo para quien nunca tuvo Plus: el servidor la decide,
 *     acá solo se anuncia).
 *   - Sos Plus: tu tarjeta (QR + código), cuánto ahorraste y los locales.
 *
 * Mercado Pago cobra solo cada mes (preapproval) y el webhook prende o
 * apaga profiles.is_verified. Vuelve a /plus?estado=listo; el webhook puede
 * tardar unos segundos más que el usuario, así que se refresca un par de
 * veces en vez de decir "no sos Plus" justo después de pagar.
 */

type Sub = { status: 'pending' | 'active' | 'paused' | 'cancelled'; current_period_end: string | null };

function fecha(iso: string | null | undefined) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' });
}

function beneficios(p: PlusProgram | null | undefined) {
  const antes = formatoMinutos(p?.early_minutes || 120);
  return [
    {
      Icon: Star,
      titulo: 'Beneficio Plus en cada local',
      texto: 'Cada lugar adherido tiene algo fijo para vos: un descuento extra, un regalo, una clase de prueba. Mostrás tu tarjeta y listo.',
    },
    {
      Icon: Timer,
      titulo: `Promos con cupo, ${antes} antes que nadie`,
      texto: 'Las promos con lugares limitados se abren primero para Plus. Reservás antes de que se agoten.',
    },
    {
      Icon: Stamp,
      titulo: 'Sellos dobles',
      texto: 'Cada visita suma el doble en las tarjetas de fidelidad: llegás antes al premio.',
    },
    {
      Icon: ArrowUpToLine,
      titulo: 'Tu reserva y tu pedido, primero',
      texto: 'El local los ve marcados y arriba de todo. Y cuando pedís sumarte a un plan, aparecés primero.',
    },
    {
      Icon: PiggyBank,
      titulo: 'Sabés cuánto ahorraste',
      texto: 'Te mostramos cuánto te ahorraste cada mes con tus beneficios y promos.',
    },
    {
      Icon: BadgeCheck,
      titulo: 'Insignia de verificado',
      texto: 'Junto a tu nombre y un anillo dorado en tu foto. La gente sabe que sos una persona real.',
    },
  ];
}

function PlusInner() {
  const { user, profile, role, loading: authLoading, refreshProfile } = useAuth();
  const params = useSearchParams();
  const volvioDePagar = params.get('estado') === 'listo';
  const router = useRouter();
  const qc = useQueryClient();

  const programQ = usePlusProgram();
  const program = programQ.data;

  const esPlus = !!program?.is_plus || !!profile?.is_verified;
  const lanzado = !!program?.launched;

  const { data: sub } = useQuery({
    queryKey: ['my_plus_sub', user?.id],
    queryFn: async () => (await sb(supabase.from('user_subscriptions')
      .select('status, current_period_end')
      .eq('user_id', user!.id)
      .order('created_at', { ascending: false })
      .limit(1).maybeSingle())) as Sub | null,
    enabled: !!user,
  });

  // El resumen dice si ya tuvo Plus (sin prueba gratis) y, si es Plus, cuánto ahorró.
  const summaryQ = useMyPlusSummary(!!user);
  const summary = summaryQ.data;
  const cardQ = useMyPlusCard(esPlus);
  const negociosQ = usePlusBusinesses(lanzado || esPlus);

  const cancelada = sub?.status === 'cancelled' || sub?.status === 'paused';
  const hasta = fecha(sub?.current_period_end);
  const trialDays = program?.trial_days ?? 0;
  // La prueba es solo para quien nunca tuvo Plus. Mientras el resumen carga
  // no se promete nada (el servidor decide igual al cobrar).
  const conPrueba = trialDays > 0 && (!user || (summaryQ.isSuccess && !summary?.since));

  // Volvió de pagar: se refresca a los 4 s y a los 12 s (el webhook de MP
  // no es instantáneo). Los timeouts se limpian si se va de la pantalla.
  useEffect(() => {
    if (!volvioDePagar || !user) return;
    const refrescar = () => {
      void refreshProfile();
      for (const k of ['plus_program', 'my_plus_sub', 'my_plus_card', 'my_plus_summary']) {
        void qc.invalidateQueries({ queryKey: [k] });
      }
    };
    const t1 = setTimeout(refrescar, 4_000);
    const t2 = setTimeout(refrescar, 12_000);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [volvioDePagar, user, refreshProfile, qc]);

  // Celebración cuando Plus aparece estando en la vuelta del pago.
  const [festejado, setFestejado] = useState(false);
  useEffect(() => {
    if (volvioDePagar && esPlus && !festejado) { setFestejado(true); void exito(); }
  }, [volvioDePagar, esPlus, festejado]);

  // ── Lista de espera ──
  const anotarse = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('join_plus_waitlist');
      if (error) throw error;
    },
    onSuccess: () => {
      void exito();
      void qc.invalidateQueries({ queryKey: ['plus_program'] });
    },
    onError: () => { void hapticError(); },
  });
  const avisame = () => {
    if (!user) { router.push(rutaLogin('/plus/')); return; }
    void golpe();
    anotarse.mutate();
  };

  // ── Suscribirse ──
  const [yendo, setYendo] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setYendo(false); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const suscribirse = async () => {
    if (!user) { router.push(rutaLogin('/plus/')); return; }
    if (yendo) return;
    setYendo(true);
    setErr(null);
    void golpe();
    try {
      const r = await iniciarCheckout<{ url?: string }>({ action: 'plus' });
      if (!r?.url) throw new Error('Mercado Pago no devolvió el link. Probá de nuevo.');
      window.location.href = r.url;
    } catch (e) {
      void hapticError();
      setErr((e as Error).message);
      setYendo(false);
      // Un 409 "todavía no está disponible" o "ya sos Plus": el estado cambió.
      void qc.invalidateQueries({ queryKey: ['plus_program'] });
    }
  };

  // ── Cancelar ──
  const [confirmar, setConfirmar] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [errCancel, setErrCancel] = useState<string | null>(null);
  const [cancelOk, setCancelOk] = useState(false);

  const cancelar = async () => {
    setCancelando(true);
    setErrCancel(null);
    try {
      await iniciarCheckout({ action: 'cancel_subscription', kind: 'plus' });
      setCancelOk(true);
      setConfirmar(false);
      void qc.invalidateQueries({ queryKey: ['my_plus_sub'] });
      void qc.invalidateQueries({ queryKey: ['plus_program'] });
      void qc.invalidateQueries({ queryKey: ['my_plus_card'] });
    } catch (e) {
      void hapticError();
      setErrCancel((e as Error).message);
    } finally {
      setCancelando(false);
    }
  };

  const volver = () => {
    if (window.history.length > 1) router.back();
    else router.push('/perfil');
  };

  if (authLoading || programQ.isLoading) return <PageSpinner onRetry={() => void programQ.refetch()} />;
  if (programQ.error || !program) {
    return (
      <div className="max-w-lg mx-auto">
        <QueryState isLoading={false} error={programQ.error ?? new Error('No pudimos cargar Pintó Plus')}
          onRetry={() => void programQ.refetch()} isRetrying={programQ.isFetching}>{null}</QueryState>
      </div>
    );
  }

  const precio = program.price;
  const ahorro = ahorroDelMes(summary);
  const negocios = negociosQ.data ?? [];

  return (
    <div className="max-w-lg mx-auto pb-10">
      <header className="flex items-center gap-3 px-4 pt-6 pb-2">
        <button onClick={volver} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint">
          <ArrowLeft size={20} />
        </button>
      </header>

      <div className="px-4">
        {volvioDePagar && !esPlus && (
          <div className="mb-4 rounded-2xl border border-line bg-surface p-4 animate-fade-in" role="status">
            <p className="font-semibold text-ink">¡Gracias! 🎉</p>
            <p className="text-sm text-muted mt-1">En cuanto Mercado Pago confirme, vas a ver tu tarjeta Plus. Suele tardar unos segundos.</p>
          </div>
        )}
        {volvioDePagar && esPlus && (
          <div className="mb-4 rounded-2xl bg-green-50 dark:bg-green-500/10 p-4 text-green-800 dark:text-green-300 animate-fade-in" role="status">
            <p className="font-semibold">¡Listo, ya sos Plus! 🎉</p>
            <p className="text-sm mt-1">Mostrá tu tarjeta en los locales para usar tu beneficio.</p>
          </div>
        )}

        {esPlus ? (
          /* ───────────── Socio Plus ───────────── */
          <>
            <h1 className="font-display font-black text-2xl text-ink mb-3">Tu tarjeta Plus</h1>
            {cardQ.isLoading ? (
              <PageSpinner fullScreen={false} onRetry={() => void cardQ.refetch()} />
            ) : cardQ.error ? (
              <QueryState isLoading={false} error={cardQ.error} onRetry={() => void cardQ.refetch()} isRetrying={cardQ.isFetching}>{null}</QueryState>
            ) : cardQ.data ? (
              <TarjetaPlus card={cardQ.data} nombre={profile?.full_name || 'Vos'} avatarUrl={profile?.avatar_url} />
            ) : (
              <p className="rounded-2xl bg-subtle p-4 text-sm text-muted">
                Estamos confirmando tu Plus. Si recién pagaste, en unos segundos aparece tu tarjeta.
              </p>
            )}

            {/* Ahorro */}
            {summary && (
              <section className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10 p-4">
                <p className="text-sm text-amber-900 dark:text-amber-200">Este mes ahorraste</p>
                <p className="font-display font-black text-3xl text-amber-900 dark:text-amber-200">{formatMoney(ahorro)}</p>
                <ul className="mt-2 space-y-0.5 text-sm text-amber-900/80 dark:text-amber-200/80">
                  <li className="flex justify-between">
                    <span>Beneficios Plus{summary.month_perk_uses ? ` (${summary.month_perk_uses} ${summary.month_perk_uses === 1 ? 'uso' : 'usos'})` : ''}</span>
                    <span>{formatMoney(summary.month_perk_savings)}</span>
                  </li>
                  <li className="flex justify-between">
                    <span>Promos canjeadas (estimado)</span>
                    <span>{formatMoney(summary.month_promo_savings)}</span>
                  </li>
                </ul>
                {precio > 0 && ahorro >= precio ? (
                  <p className="mt-3 text-sm font-semibold text-amber-900 dark:text-amber-200">Plus ya se pagó solo este mes 🎉</p>
                ) : (
                  <p className="mt-3 text-xs text-amber-900/75 dark:text-amber-200/75">Con una salida ya lo recuperás.</p>
                )}
                {summary.total_perk_savings > 0 && (
                  <p className="mt-1 text-xs text-amber-900/75 dark:text-amber-200/75">
                    Desde que sos Plus, tus beneficios suman {formatMoney(summary.total_perk_savings)}.
                  </p>
                )}
              </section>
            )}

            {summary && summary.recent.length > 0 && (
              <section className="mt-6">
                <h2 className="font-semibold text-ink mb-2">Últimos beneficios que usaste</h2>
                <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
                  {summary.recent.map(u => (
                    <li key={`${u.business_id}-${u.created_at}`}>
                      <Link href={`/local?id=${u.business_id}`} className="flex items-center gap-3 p-3 min-h-[52px]">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-ink truncate">{u.business_name}</p>
                          <p className="text-xs text-muted truncate">
                            {u.perk} · {new Date(u.created_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}
                          </p>
                        </div>
                        <span className="text-sm font-semibold text-amber-700 dark:text-amber-300">{formatMoney(u.value)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <Locales negocios={negocios} cargando={negociosQ.isLoading} titulo="Dónde usar tu beneficio" />

            <div className="mt-8 space-y-3">
              {cancelOk || cancelada ? (
                <p className="text-sm text-muted text-center">
                  Cancelaste la renovación. {hasta ? `Seguís siendo Plus hasta el ${hasta}.` : 'Seguís siendo Plus hasta el final del período que pagaste.'}
                </p>
              ) : (
                <>
                  {hasta && <p className="text-sm text-muted text-center">Se renueva solo el {hasta}.</p>}
                  <button
                    onClick={() => { setErrCancel(null); setConfirmar(true); }}
                    className="w-full min-h-[44px] text-sm font-medium text-muted"
                  >
                    Cancelar suscripción
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          /* ───────────── Todavía no es Plus ───────────── */
          <>
            <div className="rounded-3xl p-6 bg-gradient-to-br from-amber-300 via-amber-400 to-amber-500 text-amber-950 shadow-xl shadow-amber-500/25">
              <div className="flex items-center gap-2">
                <Star size={26} className="fill-amber-950 text-amber-950" aria-hidden />
                <h1 className="font-display font-black text-3xl">Pintó Plus</h1>
              </div>
              <p className="mt-2 font-display font-bold text-xl leading-tight">Salí más, pagá menos.</p>
              {lanzado ? (
                <>
                  <p className="mt-1 text-sm text-amber-950/85">
                    Beneficios en {program.businesses_with_perk} {program.businesses_with_perk === 1 ? 'local' : 'locales'} de Catamarca.
                    Con una salida ya lo recuperás.
                  </p>
                  {precio > 0 && (
                    <p className="mt-4">
                      <span className="font-display font-black text-3xl">{formatMoney(precio)}</span>
                      <span className="text-amber-950/85 text-sm">/mes · cancelás cuando quieras</span>
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-1 text-sm text-amber-950/85">Muy pronto: beneficios en los locales que te gustan. Con una salida ya lo recuperás.</p>
              )}
            </div>

            {!lanzado && <Progreso program={program} />}

            <ul className="mt-6 space-y-4">
              {beneficios(program).map(({ Icon, titulo, texto }) => (
                <li key={titulo} className="flex gap-3">
                  <span className="w-11 h-11 rounded-2xl bg-amber-50 dark:bg-amber-500/10 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
                    <Icon size={22} />
                  </span>
                  <div>
                    <p className="font-semibold text-ink">{titulo}</p>
                    <p className="text-sm text-muted leading-snug">{texto}</p>
                  </div>
                </li>
              ))}
            </ul>

            {lanzado && <Locales negocios={negocios} cargando={negociosQ.isLoading} titulo="Locales con beneficio" />}

            {role === 'business' && (
              <p className="mt-6 text-xs text-muted bg-subtle rounded-xl p-3">
                Plus es para personas. Los negocios se verifican con un plan desde su{' '}
                <Link href="/negocio" className="text-brand-500 font-medium">panel</Link>.
              </p>
            )}

            <div className="mt-8">
              {lanzado ? (
                <>
                  {err && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">{err}</p>}
                  <button
                    onClick={() => void suscribirse()}
                    disabled={yendo}
                    className="w-full min-h-[52px] rounded-2xl bg-amber-400 text-amber-950 font-bold text-base shadow-lg shadow-amber-500/30 disabled:opacity-70 active:scale-[0.98] transition"
                  >
                    {yendo ? 'Te llevamos a Mercado Pago…'
                      : conPrueba ? `Probar ${trialDays} ${trialDays === 1 ? 'día' : 'días'} gratis`
                      : 'Hacerme Plus'}
                  </button>
                  <p className="text-xs text-faint text-center mt-2">
                    {conPrueba && precio > 0
                      ? `No pagás nada durante ${trialDays} ${trialDays === 1 ? 'día' : 'días'}; después son ${formatMoney(precio)} por mes. `
                      : ''}
                    Pagás con Mercado Pago (crédito, débito o dinero en cuenta). Se renueva cada mes y lo cancelás cuando quieras.
                  </p>
                </>
              ) : program.on_waitlist || anotarse.isSuccess ? (
                <p className="w-full min-h-[52px] rounded-2xl bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 font-semibold flex items-center justify-center gap-2" role="status">
                  <Check size={18} /> Te avisamos cuando arranque ✓
                </p>
              ) : (
                <>
                  {anotarse.error && (
                    <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">
                      {(anotarse.error as Error).message || 'No pudimos anotarte. Probá de nuevo.'}
                    </p>
                  )}
                  <button
                    onClick={avisame}
                    disabled={anotarse.isPending}
                    className="w-full min-h-[52px] rounded-2xl bg-amber-400 text-amber-950 font-bold text-base shadow-lg shadow-amber-500/30 disabled:opacity-70 active:scale-[0.98] transition"
                  >
                    {anotarse.isPending ? 'Anotándote…' : 'Avisame cuando arranque'}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      <LinksLegales className="px-4 pt-8" />

      <BottomSheet
        open={confirmar}
        onClose={() => { if (!cancelando) setConfirmar(false); }}
        title="¿Cancelar Pintó Plus?"
        footer={
          <div className="space-y-2">
            {errCancel && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{errCancel}</p>}
            <button
              onClick={() => void cancelar()}
              disabled={cancelando}
              className="w-full min-h-[48px] rounded-xl bg-red-500 text-white font-semibold disabled:opacity-60"
            >
              {cancelando ? 'Cancelando…' : 'Sí, cancelar'}
            </button>
            <button onClick={() => setConfirmar(false)} disabled={cancelando} className="w-full min-h-[44px] text-sm font-medium text-muted">
              Seguir siendo Plus
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted">
          No se te va a cobrar más. Tu tarjeta y los beneficios siguen {hasta ? `hasta el ${hasta}` : 'hasta el final del período que ya pagaste'}.
          {ahorro > 0 && ` Este mes ya ahorraste ${formatMoney(ahorro)} con Plus.`}
        </p>
      </BottomSheet>
    </div>
  );
}

/** "Ya hay 6 de 10 locales con beneficio", con su barra. */
function Progreso({ program }: { program: PlusProgram }) {
  const { businesses_with_perk: hay, min_businesses: min } = program;
  const pct = min > 0 ? Math.min(100, Math.round((hay / min) * 100)) : 100;
  return (
    <div className="mt-4 rounded-2xl border border-line bg-surface p-4">
      <p className="text-sm font-medium text-ink">
        Ya hay {hay} de {min} {min === 1 ? 'local' : 'locales'} con beneficio
      </p>
      <div
        className="mt-2 h-2.5 rounded-full bg-subtle overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={min}
        aria-valuenow={hay}
        aria-label="Locales con beneficio Plus"
      >
        <div className="h-full rounded-full bg-gradient-to-r from-amber-400 to-amber-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-xs text-muted">Arranca cuando lleguemos a {min}. Anotate y te avisamos.</p>
    </div>
  );
}

/** Carrusel de locales con su beneficio en dorado. */
function Locales({ negocios, cargando, titulo }: { negocios: PlusBusiness[]; cargando: boolean; titulo: string }) {
  if (!cargando && !negocios.length) return null;
  return (
    <section className="mt-8">
      <h2 className="font-semibold text-ink mb-2">{titulo}</h2>
      {cargando ? (
        <div className="flex gap-3 overflow-hidden" aria-busy="true">
          {Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton w-40 h-28 rounded-2xl shrink-0" />)}
        </div>
      ) : (
        <ul className="-mx-4 px-4 flex gap-3 overflow-x-auto no-scrollbar snap-x">
          {negocios.map(b => (
            <li key={b.id} className="snap-start shrink-0 w-40">
              <Link href={`/local?id=${b.id}`} className="flex flex-col h-full rounded-2xl border border-line bg-surface p-3 active:scale-[0.98] transition">
                <div className="flex items-center gap-2">
                  <LogoNegocio url={b.logo_url} nombre={b.name} size={32} />
                  <p className="text-sm font-semibold text-ink truncate">{b.name}</p>
                </div>
                <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300 line-clamp-2 flex gap-1">
                  <Star size={12} className="fill-amber-400 text-amber-500 shrink-0 mt-0.5" aria-hidden />
                  {b.plus_perk}
                </p>
                <span className="mt-auto pt-2 text-[0.7rem] text-faint flex items-center gap-0.5">
                  Ver local <ChevronRight size={11} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function PlusPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <PlusInner />
    </Suspense>
  );
}
