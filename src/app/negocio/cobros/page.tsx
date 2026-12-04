'use client';

import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, Wallet, ShieldCheck, Link2, Unlink, ArrowRight } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useMyBusiness } from '@/lib/business';
import { formatMoney } from '@/lib/money';
import { exito, error as hapticError, golpe, aviso } from '@/lib/haptics';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { Banner, BusinessGate, ConfirmSheet, PageHeader, errMsg, fechaLarga, invokeFn, type BannerTone } from '@/components/business/kit';

/**
 * Cobros: conectar la cuenta de Mercado Pago del negocio.
 *
 * Sin esto el negocio no puede vender en la app. Cada pedido se cobra con
 * el token del negocio y `marketplace_fee` (024): Mercado Pago le acredita
 * la venta menos la comisión, y la comisión a Pintó. Por eso la pantalla
 * explica la cuenta con un ejemplo en pesos: "comisión del 8 %" se entiende
 * menos que "vendés $10.000, te llegan $9.200".
 */

interface PaymentsStatus {
  connected: boolean;
  connected_at: string | null;
  commission_pct: number;
}

// Lo que devuelve mp-oauth en la vuelta (?mp=). Sin esto el dueño volvía
// de Mercado Pago a una pantalla igual a la de antes y no sabía si salió.
const RESULTADOS: Record<string, { tone: BannerTone; title: string; text: string }> = {
  ok: { tone: 'ok', title: '¡Listo! Ya podés cobrar en Pintó', text: 'Tus clientes ya pueden pedir y pagar desde tu página. La plata te llega directo a tu Mercado Pago.' },
  error: { tone: 'error', title: 'No se pudo conectar', text: 'Mercado Pago no confirmó la conexión. Probá de nuevo en un rato.' },
  cancelado: { tone: 'warn', title: 'Cancelaste la conexión', text: 'No pasa nada: cuando quieras, tocá “Conectar Mercado Pago” de nuevo.' },
  vencido: { tone: 'warn', title: 'El enlace venció', text: 'Pasó demasiado tiempo en Mercado Pago. Volvé a tocar “Conectar” y terminalo de una.' },
};

const EJEMPLO = 10_000;

function CobrosInner() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const [resultado, setResultado] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [actionError, setActionError] = useState('');

  // El resultado se lee una vez y se saca de la URL: si quedaba, al
  // recargar o volver atrás el cartel de "¡Listo!" aparecía de nuevo.
  useEffect(() => {
    const mp = params.get('mp');
    if (!mp) return;
    setResultado(mp);
    if (mp === 'ok') void exito();
    else void aviso();
    router.replace('/negocio/cobros/');
  }, [params, router]);

  const statusQ = useQuery({
    queryKey: ['business_payments_status', business?.id],
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc('business_payments_status', { p_business_id: business!.id });
      if (e) throw e;
      return data as PaymentsStatus;
    },
    enabled: !!business?.id,
  });

  const connect = useMutation({
    mutationFn: async () => {
      const { url } = await invokeFn<{ url: string }>('mp-connect', { business_id: business!.id });
      if (!url) throw new Error('Mercado Pago no devolvió el enlace. Probá de nuevo.');
      return url;
    },
    onMutate: () => { setActionError(''); void golpe(); },
    // Navegación dura: Mercado Pago es otro sitio y vuelve por redirect.
    onSuccess: (url) => { window.location.href = url; },
    onError: (e) => { void hapticError(); setActionError(errMsg(e, 'No se pudo iniciar la conexión')); },
  });

  const disconnect = useMutation({
    mutationFn: async () => {
      const { error: e } = await supabase.rpc('disconnect_mercadopago', { p_business_id: business!.id });
      if (e) throw e;
    },
    onMutate: () => setActionError(''),
    onSuccess: () => {
      void exito();
      setConfirmOff(false);
      setResultado(null);
    },
    onError: (e) => { void hapticError(); setActionError(errMsg(e, 'No se pudo desconectar')); setConfirmOff(false); },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['business_payments_status', business?.id] });
    },
  });

  const status = statusQ.data;
  const pct = Number(status?.commission_pct ?? 8);
  const llega = EJEMPLO * (1 - pct / 100);
  const res = resultado ? RESULTADOS[resultado] : null;

  return (
    <div className="max-w-lg mx-auto pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader title="Cobros" subtitle="Mercado Pago conectado a tu negocio" />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
      >
        <div className="px-4 space-y-4">
          {res && (
            <Banner tone={res.tone} title={res.title} onClose={() => setResultado(null)}>{res.text}</Banner>
          )}
          {actionError && <Banner tone="error" onClose={() => setActionError('')}>{actionError}</Banner>}

          {statusQ.isLoading ? (
            <div className="space-y-3" aria-busy="true">
              <div className="skeleton h-36 rounded-3xl" />
              <div className="skeleton h-28 rounded-3xl" />
            </div>
          ) : statusQ.error ? (
            <Banner tone="error" title="No pudimos ver el estado de tus cobros">
              <button onClick={() => { void statusQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
            </Banner>
          ) : status?.connected ? (
            <section className="rounded-3xl border border-green-200 dark:border-green-500/30 bg-green-50 dark:bg-green-500/10 p-5">
              <div className="flex items-center gap-3">
                <span className="w-12 h-12 rounded-2xl bg-green-500 text-white flex items-center justify-center shrink-0">
                  <ShieldCheck size={24} />
                </span>
                <div className="min-w-0">
                  <p className="font-display font-bold text-ink">Mercado Pago conectado</p>
                  <p className="text-xs text-muted">
                    {status.connected_at ? `Desde el ${fechaLarga(status.connected_at)}` : 'Listo para cobrar'}
                  </p>
                </div>
              </div>
              <p className="text-sm text-ink-soft mt-4">
                Tus clientes pagan desde tu página y la plata entra a tu cuenta de Mercado Pago al instante.
                Las ventas las seguís en <Link href="/negocio/pedidos/" className="font-semibold text-brand-600 underline">Pedidos</Link>.
              </p>
              <button
                type="button"
                onClick={() => { void aviso(); setConfirmOff(true); }}
                className="mt-4 w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-line-strong bg-surface text-sm font-semibold text-muted"
              >
                <Unlink size={16} /> Desconectar
              </button>
            </section>
          ) : (
            <section className="rounded-3xl bg-gradient-to-br from-brand-500 to-accent-500 text-white p-5 shadow-lg">
              <p className="text-3xl" aria-hidden>💸</p>
              <h2 className="font-display font-bold text-xl mt-2">Cobrá tus ventas en Pintó</h2>
              <p className="text-sm text-white/90 mt-1">
                Conectá tu Mercado Pago una sola vez y tus clientes pueden pedir y pagar desde tu página.
                Sin transferencias, sin “te mando el comprobante”.
              </p>
              <button
                type="button"
                onClick={() => connect.mutate()}
                disabled={connect.isPending}
                className="mt-5 w-full min-h-[52px] flex items-center justify-center gap-2 rounded-2xl bg-white text-brand-600 font-bold text-base shadow-md active:scale-[0.98] transition disabled:opacity-70"
              >
                <Link2 size={18} /> {connect.isPending ? 'Abriendo Mercado Pago…' : 'Conectar Mercado Pago'}
              </button>
              <p className="text-[0.7rem] text-white/80 mt-2 text-center">
                Te lleva a Mercado Pago para autorizar. Nunca vemos tu clave.
              </p>
            </section>
          )}

          {/* Cómo funciona: la cuenta con números, no con porcentajes */}
          <section className="rounded-3xl border border-line bg-surface p-5 shadow-sm">
            <h3 className="font-display font-bold text-ink">¿Cuánto te queda?</h3>
            <p className="text-sm text-muted mt-1">
              Pintó se queda con el <strong className="text-ink">{pct.toLocaleString('es-AR')}%</strong> de cada venta, automático.
              El resto va directo a tu cuenta.
            </p>
            <div className="mt-4 rounded-2xl bg-subtle p-4 flex items-center justify-between gap-2">
              <div>
                <p className="text-[0.65rem] uppercase font-bold text-faint">Vendés</p>
                <p className="font-display font-bold text-lg text-ink">{formatMoney(EJEMPLO)}</p>
              </div>
              <ArrowRight className="text-faint shrink-0" size={18} />
              <div className="text-right">
                <p className="text-[0.65rem] uppercase font-bold text-faint">Te llegan</p>
                <p className="font-display font-bold text-lg text-green-600 dark:text-green-400">{formatMoney(llega)}</p>
              </div>
            </div>
            <p className="text-xs text-faint mt-2">
              Mercado Pago puede cobrar su propio cargo según el plazo de acreditación que tengas elegido en tu cuenta.
            </p>
          </section>

          <section className="rounded-3xl border border-line bg-surface p-5 shadow-sm space-y-3">
            <h3 className="font-display font-bold text-ink">Cómo pagan tus clientes</h3>
            <Item icon={<CreditCard size={18} />} title="Tarjeta de crédito o débito" text="Desde la app, sin salir de Pintó." />
            <Item icon={<Wallet size={18} />} title="Dinero en cuenta de Mercado Pago" text="El que ya tienen en su billetera." />
            <p className="text-xs text-muted pt-1">
              En la app no hay pago en efectivo: así el pedido llega ya pagado y no hay sorpresas en el mostrador.
              Si tenés que devolver una compra, lo hacés desde el pedido con “Devolver dinero”.
            </p>
          </section>
        </div>
      </BusinessGate>

      <ConfirmSheet
        open={confirmOff}
        title="¿Desconectar Mercado Pago?"
        confirmLabel="Desconectar"
        danger
        busy={disconnect.isPending}
        onCancel={() => setConfirmOff(false)}
        onConfirm={() => disconnect.mutate()}
      >
        <p>Tus clientes van a dejar de poder pedir y pagar desde tu página hasta que vuelvas a conectar.</p>
        <p>Los pedidos que ya están pagados siguen en tu lista, pero sin la cuenta conectada no vas a poder devolver dinero desde la app.</p>
      </ConfirmSheet>
    </div>
  );
}

function Item({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="w-9 h-9 rounded-xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 flex items-center justify-center shrink-0">{icon}</span>
      <div>
        <p className="text-sm font-semibold text-ink">{title}</p>
        <p className="text-xs text-muted">{text}</p>
      </div>
    </div>
  );
}

// useSearchParams en export estático necesita un Suspense alrededor: sin
// él, `next build` corta con "should be wrapped in a suspense boundary".
export default function CobrosPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <CobrosInner />
    </Suspense>
  );
}
