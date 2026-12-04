'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { exito, error as hapticError } from '@/lib/haptics';

/**
 * Lo que gana Pintó: comisiones de los pedidos + mensualidades de negocios
 * + Pintó Plus. Los montos salen de public.payments, que llena el webhook de
 * Mercado Pago con lo que MP confirma (no con lo que el cliente dice).
 *
 * La plata ya está en la cuenta de Mercado Pago de Pintó: las comisiones
 * las separa MP en cada venta (marketplace_fee) y las suscripciones las
 * cobra directo. Esto es para mirar, no para mover nada.
 */

type Rango = 'hoy' | '7d' | 'mes' | 'mes_pasado';

function rango(r: Rango): [Date, Date] {
  const ahora = new Date();
  const inicioDia = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  if (r === 'hoy') return [inicioDia, new Date(inicioDia.getTime() + 86_400_000)];
  if (r === '7d') return [new Date(inicioDia.getTime() - 6 * 86_400_000), new Date(inicioDia.getTime() + 86_400_000)];
  if (r === 'mes') return [new Date(ahora.getFullYear(), ahora.getMonth(), 1), new Date(ahora.getFullYear(), ahora.getMonth() + 1, 1)];
  return [new Date(ahora.getFullYear(), ahora.getMonth() - 1, 1), new Date(ahora.getFullYear(), ahora.getMonth(), 1)];
}

const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;

interface Earnings {
  commissions: number; gmv: number; business_plans: number; plus: number; orders: number;
  active_business_plans: number; active_plus: number; connected_businesses: number;
}

export function Ingresos() {
  const [r, setR] = useState<Rango>('mes');
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['admin', 'earnings', r],
    queryFn: async () => {
      const [desde, hasta] = rango(r);
      const { data, error } = await supabase.rpc('platform_earnings', { p_from: desde.toISOString(), p_to: hasta.toISOString() });
      if (error) throw error;
      return data as Earnings;
    },
  });

  const cfg = useQuery({
    queryKey: ['admin', 'platform_settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('platform_settings').select('commission_pct, plus_price').single();
      if (error) throw error;
      return data as { commission_pct: number; plus_price: number };
    },
  });

  const [pct, setPct] = useState('');
  const [plus, setPlus] = useState('');
  const guardar = useMutation({
    mutationFn: async () => {
      const cambios: Record<string, number> = {};
      if (pct) {
        const v = Number(pct.replace(',', '.'));
        if (!(v >= 0 && v <= 50)) throw new Error('La comisión tiene que estar entre 0 y 50 %');
        cambios.commission_pct = v;
      }
      if (plus) {
        const v = Number(plus.replace(/\./g, ''));
        if (!(v > 0)) throw new Error('Precio inválido');
        cambios.plus_price = v;
      }
      if (!Object.keys(cambios).length) return;
      const { error } = await supabase.from('platform_settings').update(cambios).eq('id', true);
      if (error) throw error;
    },
    onSuccess: () => {
      void exito();
      setPct('');
      setPlus('');
      void qc.invalidateQueries({ queryKey: ['admin', 'platform_settings'] });
    },
    onError: () => void hapticError(),
  });

  const total = q.data ? Number(q.data.commissions) + Number(q.data.business_plans) + Number(q.data.plus) : 0;

  return (
    <div className="space-y-4">
      <div className="flex gap-2 overflow-x-auto">
        {([['hoy', 'Hoy'], ['7d', '7 días'], ['mes', 'Este mes'], ['mes_pasado', 'Mes pasado']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setR(k)} aria-pressed={r === k}
            className={`min-h-[44px] px-4 rounded-full text-sm font-semibold whitespace-nowrap ${r === k ? 'bg-ink text-canvas' : 'bg-subtle text-muted'}`}>
            {l}
          </button>
        ))}
      </div>

      {q.isPending && <div className="skeleton h-32 rounded-3xl" />}
      {q.isError && (
        <div role="alert" className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-soft">
          No se pudieron cargar los ingresos: {(q.error as Error).message}
          <button onClick={() => q.refetch()} className="block mt-2 font-semibold text-brand-500 min-h-[44px]">Reintentar</button>
        </div>
      )}
      {q.data && (
        <>
          <div className="rounded-3xl bg-gradient-to-br from-brand-500 to-accent-500 text-white p-5">
            <p className="text-sm opacity-90">Ingresos de Pintó</p>
            <p className="text-4xl font-display font-extrabold mt-1">{pesos(total)}</p>
            <p className="text-xs opacity-80 mt-1">Ya acreditados en tu cuenta de Mercado Pago</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Dato titulo="Comisiones" valor={pesos(Number(q.data.commissions))} sub={`${q.data.orders} pedidos · ${pesos(Number(q.data.gmv))} vendidos`} />
            <Dato titulo="Planes de negocios" valor={pesos(Number(q.data.business_plans))} sub={`${q.data.active_business_plans} negocios pagando`} />
            <Dato titulo="Pintó Plus" valor={pesos(Number(q.data.plus))} sub={`${q.data.active_plus} personas`} />
            <Dato titulo="Negocios cobrando" valor={String(q.data.connected_businesses)} sub="con Mercado Pago conectado" />
          </div>
        </>
      )}

      <div className="rounded-2xl border border-line bg-surface p-4 space-y-3">
        <p className="text-sm font-bold text-ink">Precios de la plataforma</p>
        <label className="block text-xs text-muted" htmlFor="adm-pct">
          Comisión por venta (actual: {cfg.data ? `${cfg.data.commission_pct}%` : '…'})
        </label>
        <input id="adm-pct" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="Ej: 8"
          className="w-full rounded-xl border border-line bg-canvas px-3 py-3 text-ink" />
        <label className="block text-xs text-muted" htmlFor="adm-plus">
          Pintó Plus por mes (actual: {cfg.data ? pesos(Number(cfg.data.plus_price)) : '…'})
        </label>
        <input id="adm-plus" inputMode="numeric" value={plus} onChange={(e) => setPlus(e.target.value)} placeholder="Ej: 2499"
          className="w-full rounded-xl border border-line bg-canvas px-3 py-3 text-ink" />
        <p className="text-xs text-faint">
          La comisión nueva aplica a los pedidos que se hagan desde ahora. El precio de Plus, a las suscripciones nuevas
          (Mercado Pago no cambia el monto de las que ya existen). Los precios de los planes de negocio están en la
          tabla pricing_plans.
        </p>
        <button onClick={() => guardar.mutate()} disabled={guardar.isPending || (!pct && !plus)}
          className="w-full min-h-[44px] rounded-xl bg-brand-500 text-white text-sm font-bold disabled:opacity-50">
          {guardar.isPending ? 'Guardando…' : 'Guardar'}
        </button>
        {guardar.error && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{(guardar.error as Error).message}</p>}
      </div>
    </div>
  );
}

function Dato({ titulo, valor, sub }: { titulo: string; valor: string; sub: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <p className="text-xs text-muted">{titulo}</p>
      <p className="text-xl font-display font-bold text-ink mt-1">{valor}</p>
      <p className="text-[0.7rem] text-faint mt-1">{sub}</p>
    </div>
  );
}
