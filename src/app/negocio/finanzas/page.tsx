'use client';

import { useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { BusinessTransaction } from '@/types/database';
import { parseMoney } from '@/lib/money';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { useMyBusiness } from '@/lib/business';
import { exito, error as hapticError, aviso } from '@/lib/haptics';

type Period = 'day' | 'week' | 'month';

/** Tope de movimientos listados. Los totales NO dependen de esto. */
const LIST_LIMIT = 100;

function periodStart(p: Period): string {
  const now = new Date();
  if (p === 'day') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  if (p === 'week') {
    // En Argentina la semana empieza el lunes. getDay() devuelve 0 para el
    // domingo, así que con `- getDay()` el domingo arrancaba una semana
    // nueva y el lunes veía los números de ayer como "semana pasada".
    const daysSinceMonday = (now.getDay() + 6) % 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday).toISOString();
  }
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
}

interface FinanceSummary { income: number; expense: number; balance: number; count: number }

export default function FinanzasPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [expenseError, setExpenseError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [period, setPeriod] = useState<Period>('week');
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [expForm, setExpForm] = useState({ amount: '', description: '', category: 'insumos' });

  const { business, isLoading: loadingBusiness, error: businessError, refetch: refetchBusiness, isFetching: fetchingBusiness } = useMyBusiness();
  const from = periodStart(period);

  // Totales sumados en la base. Antes se sumaba en el teléfono lo que
  // bajaba, y PostgREST corta en 1000 filas: un mes movido mostraba
  // totales truncados sin ningún aviso.
  const summary = useQuery({
    queryKey: ['biz_finance_summary', business?.id, period, from],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_finance_summary', {
        p_business_id: business!.id,
        p_from: from,
      });
      if (error) throw error;
      const d = data as FinanceSummary;
      return { income: Number(d.income), expense: Number(d.expense), balance: Number(d.balance), count: Number(d.count) };
    },
    enabled: !!business,
  });

  const list = useQuery({
    queryKey: ['biz_transactions', business?.id, period, from],
    queryFn: async () => {
      const data = await sb(supabase.from('business_transactions').select('*')
        .eq('business_id', business!.id).gte('transaction_date', from)
        .order('transaction_date', { ascending: false })
        .limit(LIST_LIMIT));
      return (data ?? []) as BusinessTransaction[];
    },
    enabled: !!business,
  });

  const invalidateFinance = () => {
    queryClient.invalidateQueries({ queryKey: ['biz_transactions'] });
    queryClient.invalidateQueries({ queryKey: ['biz_finance_summary'] });
  };

  const addExpense = useMutation({
    mutationFn: async () => {
      if (!business) return;
      // parseFloat('1.500,50') daba NaN y el insert fallaba en silencio
      // (amount es NOT NULL). parseMoney entiende el formato argentino.
      const amount = parseMoney(expForm.amount);
      if (amount == null || amount <= 0) {
        throw new Error('Poné un importe válido, por ejemplo 1.500,50');
      }
      const { error } = await supabase.from('business_transactions').insert({
        business_id: business.id, type: 'expense',
        amount,
        description: expForm.description.trim() || '📦 Gasto general',
        category: expForm.category,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      void exito();
      invalidateFinance();
      setShowAddExpense(false);
      setExpenseError('');
      setExpForm({ amount: '', description: '', category: 'insumos' });
    },
    onError: (err: any) => { void hapticError(); setExpenseError(err?.message ?? 'No se pudo registrar el gasto'); },
  });

  // Antes no había forma de corregir un gasto cargado mal: quedaba para
  // siempre en el balance. La policy de 004 ya deja al dueño borrar los
  // movimientos de su negocio.
  const deleteTx = useMutation({
    mutationFn: async (id: string) => {
      const rows = await sb(supabase.from('business_transactions').delete().eq('id', id).select('id'));
      if (!rows?.length) throw new Error('No se pudo borrar el movimiento');
    },
    onMutate: () => setDeleteError(''),
    onSuccess: () => { void exito(); invalidateFinance(); },
    onError: (err: any) => { void hapticError(); setDeleteError(err?.message ?? 'No se pudo borrar el movimiento'); },
  });

  if (loadingBusiness) return <PageSpinner />;
  if (businessError) return (
    <div className="max-w-lg mx-auto">
      <QueryState isLoading={false} error={businessError} onRetry={() => { void refetchBusiness(); }} isRetrying={fetchingBusiness}>{null}</QueryState>
    </div>
  );
  if (!business) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-5xl mb-3">💰</p>
      <p className="text-muted font-medium mb-1">Todavía no creaste tu negocio</p>
      <p className="text-sm text-faint mb-6">Las finanzas se habilitan cuando tengas uno</p>
      <button onClick={() => router.push('/negocio/nuevo')}
        className="px-6 min-h-[44px] bg-accent-500 text-white rounded-xl font-medium shadow-md">Crear mi negocio</button>
    </div>
  );

  // Sin datos (cargando o con error) se muestra "—", no $0: un $0 por un
  // corte de red se leía como "no vendí nada".
  const s = summary.data;
  const money = (n: number | undefined) => (n === undefined ? '—' : `$${Math.abs(n).toLocaleString('es-AR')}`);
  const balance = s?.balance ?? 0;
  const transactions = list.data;

  const inputClass = "w-full px-3 py-2.5 rounded-xl border border-line-strong bg-surface text-sm focus:border-accent-400 outline-none";

  return (
    <div className="max-w-lg mx-auto pb-20">
      <header className="px-4 pt-6 pb-3">
        <h1 className="text-xl font-display font-bold">💰 Finanzas</h1>
        <p className="text-sm text-faint">Controlá tu flujo de plata</p>
      </header>

      <div className="px-4">
        {/* Period Selector */}
        <div className="flex bg-subtle rounded-xl p-1 mb-4">
          {(['day', 'week', 'month'] as Period[]).map(p => (
            <button key={p} onClick={() => setPeriod(p)} aria-pressed={period === p}
              className={`flex-1 min-h-[40px] py-2 text-xs font-black rounded-lg transition
                ${period === p ? 'bg-surface text-accent-600 shadow-sm' : 'text-faint'}`}>
              {p === 'day' ? '📅 Hoy' : p === 'week' ? '📆 Semana' : '🗓️ Mes'}
            </button>
          ))}
        </div>

        {summary.error && (
          <div className="mb-3 flex items-center justify-between gap-2 text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2">
            <span>No se pudieron calcular los totales.</span>
            <button onClick={() => { void summary.refetch(); }} className="min-h-[36px] px-2 font-bold underline">Reintentar</button>
          </div>
        )}

        {/* Balance Cards */}
        <div className="grid grid-cols-3 gap-2 mb-4">
          <div className="bg-gradient-to-br from-green-50 to-emerald-100/50 rounded-2xl p-3 border border-green-100">
            <p className="text-[0.55rem] text-green-600 font-black uppercase mb-0.5">📈 Ingresos</p>
            <p className="text-base font-black text-green-700">{money(s?.income)}</p>
          </div>
          <div className="bg-gradient-to-br from-red-50 to-rose-100/50 rounded-2xl p-3 border border-red-100">
            <p className="text-[0.55rem] text-red-500 font-black uppercase mb-0.5">📉 Gastos</p>
            <p className="text-base font-black text-red-600">{money(s?.expense)}</p>
          </div>
          <div className={`rounded-2xl p-3 border ${balance >= 0 ? 'bg-gradient-to-br from-blue-50 to-indigo-100/50 border-blue-100' : 'bg-gradient-to-br from-orange-50 to-amber-100/50 border-orange-100'}`}>
            <p className="text-[0.55rem] font-black uppercase mb-0.5" style={{ color: balance >= 0 ? '#2563eb' : '#ea580c' }}>
              {balance >= 0 ? '🚀' : '⚠️'} Balance
            </p>
            <p className="text-base font-black" style={{ color: balance >= 0 ? '#1d4ed8' : '#c2410c' }}>
              {s && balance < 0 ? '-' : ''}{money(s?.balance)}
            </p>
          </div>
        </div>

        {/* Add Expense */}
        <button onClick={() => setShowAddExpense(!showAddExpense)}
          className="w-full flex items-center justify-center gap-2 py-2.5 mb-3 bg-surface border-2 border-dashed border-line-strong text-muted font-bold rounded-xl text-sm hover:border-red-300 hover:text-red-400 transition">
          📝 Registrar gasto
        </button>

        {showAddExpense && (
          <div className="bg-surface rounded-2xl border border-line shadow-lg p-4 mb-4 space-y-3">
            {expenseError && (
              <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">⚠️ {expenseError}</p>
            )}
            {/* type="number" rechaza "1.500,50" en teclados es-AR: el campo
                quedaba vacío y no se entendía por qué. Ahora es texto y lo
                normaliza parseMoney(). */}
            <input type="text" inputMode="decimal" placeholder="💲 Monto (ej: 1.500,50)" value={expForm.amount}
              onChange={e => { setExpForm({ ...expForm, amount: e.target.value }); setExpenseError(''); }}
              className={inputClass} />
            <input type="text" placeholder="📋 ¿En qué gastaste?" value={expForm.description}
              onChange={e => setExpForm({ ...expForm, description: e.target.value })} className={inputClass} />
            <select value={expForm.category} onChange={e => setExpForm({ ...expForm, category: e.target.value })} className={inputClass}>
              <option value="insumos">📦 Insumos</option>
              <option value="alquiler">🏠 Alquiler</option>
              <option value="sueldos">👥 Sueldos</option>
              <option value="servicios">💡 Servicios</option>
              <option value="marketing">📣 Marketing</option>
              <option value="general">🔧 General</option>
            </select>
            <button onClick={() => addExpense.mutate()} disabled={!expForm.amount || addExpense.isPending}
              className="w-full py-3 bg-red-500 text-white font-bold rounded-xl disabled:opacity-40 shadow-md transition active:scale-[0.98]">
              {addExpense.isPending ? '⏳ Guardando...' : '💸 Registrar gasto'}
            </button>
          </div>
        )}

        {/* Transactions */}
        <div className="space-y-2">
          <p className="text-[0.6rem] font-black text-faint uppercase tracking-widest">
            {period === 'day' ? 'Movimientos de hoy' : period === 'week' ? 'Movimientos de la semana' : 'Movimientos del mes'}
          </p>
          {deleteError && (
            <p role="alert" className="text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-lg px-3 py-2">⚠️ {deleteError}</p>
          )}
          {list.isLoading || list.error ? (
            <QueryState isLoading={list.isLoading} error={list.error} onRetry={() => { void list.refetch(); }} isRetrying={list.isFetching}>{null}</QueryState>
          ) : !transactions?.length ? (
            <div className="text-center py-10">
              <p className="text-4xl mb-2">🤷</p>
              <p className="text-sm text-faint">Sin movimientos</p>
              <p className="text-xs text-faint mt-1">Los ingresos se registran automáticamente al aprobar reservas ✅</p>
            </div>
          ) : (
            transactions.map(tx => (
              <div key={tx.id} className="flex items-center gap-3 p-3 bg-surface rounded-xl border border-line">
                <div className={`w-9 h-9 rounded-full flex items-center justify-center text-lg ${tx.type === 'income' ? 'bg-green-50' : 'bg-red-50'}`}>
                  {tx.type === 'income' ? '💰' : '💸'}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-ink truncate">{tx.description}</p>
                  <p className="text-[0.55rem] text-faint font-medium">{tx.category} · {new Date(tx.transaction_date).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
                </div>
                <p className={`text-sm font-black shrink-0 ${tx.type === 'income' ? 'text-green-600' : 'text-red-500'}`}>
                  {tx.type === 'income' ? '+' : '-'}${Number(tx.amount).toLocaleString('es-AR')}
                </p>
                <button
                  onClick={() => {
                    void aviso();
                    if (confirm(`¿Borrar "${tx.description}"? Se descuenta del balance y no se puede deshacer.`)) deleteTx.mutate(tx.id);
                  }}
                  disabled={deleteTx.isPending}
                  aria-label={`Borrar movimiento ${tx.description}`}
                  className="-mr-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint hover:text-red-500 disabled:opacity-40 shrink-0"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))
          )}
          {transactions && s && s.count > transactions.length && (
            <p className="text-[0.65rem] text-faint text-center pt-1">
              Mostrando los últimos {transactions.length} de {s.count} movimientos. Los totales de arriba incluyen todos.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
