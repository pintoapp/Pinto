'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BadgeCheck, ArrowUpToLine, Heart, PartyPopper } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { formatMoney } from '@/lib/money';
import { iniciarCheckout } from '@/lib/checkout';
import { rutaLogin } from '@/lib/volver';
import { golpe, exito, error as hapticError } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { BottomSheet } from '@/components/social/BottomSheet';

/**
 * Pintó Plus: la suscripción de las personas.
 *
 * Desde 024 "verificado" = "paga": la insignia ya no se pide ni se gana por
 * canjes, viene con Plus. Mercado Pago cobra solo cada mes (preapproval) y
 * el webhook prende o apaga profiles.is_verified.
 *
 * Vuelve de Mercado Pago a /plus?estado=listo. El webhook puede tardar unos
 * segundos más que el usuario, así que se refresca el perfil un par de
 * veces en vez de decir "no sos Plus" justo después de pagar.
 */

type Sub = { status: 'pending' | 'active' | 'paused' | 'cancelled'; current_period_end: string | null };

const BENEFICIOS = [
  {
    Icon: BadgeCheck,
    titulo: 'Insignia de verificado',
    texto: 'Junto a tu nombre en planes, en tu perfil y en tus solicitudes. La gente sabe que sos una persona real.',
  },
  {
    Icon: ArrowUpToLine,
    titulo: 'Tus solicitudes, primero',
    texto: 'Cuando pedís sumarte a un plan, aparecés arriba de todo ante el organizador.',
  },
  {
    Icon: Heart,
    titulo: 'Apoyás a Pintó',
    texto: 'Es una app hecha en Catamarca. Con Plus la ayudás a seguir creciendo.',
  },
];

function fecha(iso: string | null | undefined) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' });
}

function PlusInner() {
  const { user, profile, role, loading: authLoading, refreshProfile } = useAuth();
  const params = useSearchParams();
  const volvioDePagar = params.get('estado') === 'listo';
  const router = useRouter();
  const qc = useQueryClient();

  const { data: precio } = useQuery({
    queryKey: ['platform_settings', 'plus_price'],
    queryFn: async () => {
      const d = (await sb(supabase.from('platform_settings').select('plus_price').maybeSingle())) as { plus_price: number } | null;
      return d ? Number(d.plus_price) : null;
    },
    staleTime: 10 * 60_000,
  });

  const { data: tienePlus, isLoading: plusLoading } = useQuery({
    queryKey: ['user_has_plus', user?.id],
    queryFn: async () => !!(await sb(supabase.rpc('user_has_plus', { p_user_id: user!.id }))),
    enabled: !!user,
  });

  const { data: sub } = useQuery({
    queryKey: ['my_plus_sub', user?.id],
    queryFn: async () => (await sb(supabase.from('user_subscriptions')
      .select('status, current_period_end')
      .eq('user_id', user!.id)
      .order('created_at', { ascending: false })
      .limit(1).maybeSingle())) as Sub | null,
    enabled: !!user,
  });

  const esPlus = !!profile?.is_verified || !!tienePlus;
  const cancelada = sub?.status === 'cancelled' || sub?.status === 'paused';
  const hasta = fecha(sub?.current_period_end);

  // Volvió de pagar: se refresca a los 4 s y a los 12 s (el webhook de MP
  // no es instantáneo). Los timeouts se limpian si se va de la pantalla.
  useEffect(() => {
    if (!volvioDePagar || !user) return;
    const refrescar = () => {
      void refreshProfile();
      void qc.invalidateQueries({ queryKey: ['user_has_plus'] });
      void qc.invalidateQueries({ queryKey: ['my_plus_sub'] });
    };
    const t1 = setTimeout(refrescar, 4_000);
    const t2 = setTimeout(refrescar, 12_000);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [volvioDePagar, user, refreshProfile, qc]);

  // Celebración cuando la insignia aparece estando en la vuelta del pago.
  const [festejado, setFestejado] = useState(false);
  useEffect(() => {
    if (volvioDePagar && esPlus && !festejado) { setFestejado(true); void exito(); }
  }, [volvioDePagar, esPlus, festejado]);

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
      void qc.invalidateQueries({ queryKey: ['user_has_plus'] });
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

  if (authLoading || (user && plusLoading)) return <PageSpinner />;

  return (
    <div className="max-w-lg mx-auto pb-10">
      <header className="flex items-center gap-3 px-4 pt-6 pb-2">
        <button onClick={volver} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint">
          <ArrowLeft size={20} />
        </button>
      </header>

      <div className="px-4">
        <div className="rounded-3xl p-6 text-white bg-gradient-to-br from-brand-500 via-brand-500 to-accent-500 shadow-xl shadow-brand-500/20">
          <div className="flex items-center gap-2">
            <BadgeCheck size={28} className="fill-white text-brand-500" />
            <h1 className="font-display font-black text-3xl">Pintó Plus</h1>
          </div>
          <p className="mt-2 text-white/90 text-sm leading-relaxed">
            Destacate en los planes y mostrá que sos de verdad.
          </p>
          {precio != null && !esPlus && (
            <p className="mt-4">
              <span className="font-display font-black text-3xl">{formatMoney(precio)}</span>
              <span className="text-white/85 text-sm"> por mes</span>
            </p>
          )}
          {esPlus && (
            <p className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1.5 text-sm font-bold">
              <PartyPopper size={16} /> Ya sos Plus
            </p>
          )}
        </div>

        {volvioDePagar && !esPlus && (
          <div className="mt-4 rounded-2xl border border-line bg-surface p-4 animate-fade-in" role="status">
            <p className="font-semibold text-ink">¡Gracias! 🎉</p>
            <p className="text-sm text-muted mt-1">En cuanto Mercado Pago confirme, vas a ver tu insignia. Suele tardar unos segundos.</p>
          </div>
        )}
        {volvioDePagar && esPlus && (
          <div className="mt-4 rounded-2xl bg-green-50 dark:bg-green-500/10 p-4 text-green-800 dark:text-green-300 animate-fade-in" role="status">
            <p className="font-semibold">¡Listo, ya sos Plus! 🎉</p>
            <p className="text-sm mt-1">Tu insignia ya aparece junto a tu nombre.</p>
          </div>
        )}

        <ul className="mt-6 space-y-4">
          {BENEFICIOS.map(({ Icon, titulo, texto }) => (
            <li key={titulo} className="flex gap-3">
              <span className="w-11 h-11 rounded-2xl bg-brand-50 dark:bg-brand-500/10 text-brand-500 flex items-center justify-center shrink-0">
                <Icon size={22} />
              </span>
              <div>
                <p className="font-semibold text-ink">{titulo}</p>
                <p className="text-sm text-muted leading-snug">{texto}</p>
              </div>
            </li>
          ))}
        </ul>

        {role === 'business' && !esPlus && (
          <p className="mt-6 text-xs text-muted bg-subtle rounded-xl p-3">
            Plus es para personas. Los negocios se verifican con un plan desde su{' '}
            <Link href="/negocio" className="text-brand-500 font-medium">panel</Link>.
          </p>
        )}

        <div className="mt-8">
          {esPlus ? (
            <div className="space-y-3">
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
          ) : (
            <>
              {err && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">{err}</p>}
              <button
                onClick={() => void suscribirse()}
                disabled={yendo}
                className="w-full min-h-[52px] rounded-2xl bg-brand-500 text-white font-bold text-base shadow-lg shadow-brand-500/25 disabled:opacity-70 active:scale-[0.98] transition"
              >
                {yendo ? 'Te llevamos a Mercado Pago…' : user ? 'Hacerme Plus' : 'Entrar para hacerme Plus'}
              </button>
              <p className="text-xs text-faint text-center mt-2">
                Pagás con Mercado Pago (crédito, débito o dinero en cuenta). Se renueva cada mes y lo cancelás cuando quieras.
              </p>
            </>
          )}
        </div>
      </div>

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
          No se te va a cobrar más. Tu insignia y los beneficios siguen {hasta ? `hasta el ${hasta}` : 'hasta el final del período que ya pagaste'}.
        </p>
      </BottomSheet>
    </div>
  );
}

export default function PlusPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <PlusInner />
    </Suspense>
  );
}
