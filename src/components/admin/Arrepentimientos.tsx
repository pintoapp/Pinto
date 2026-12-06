'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { sbList, sb } from '@/lib/sb';
import { QueryState } from '@/components/shared/QueryState';
import { exito, error as hapticError } from '@/lib/haptics';

/**
 * Pedidos del Botón de arrepentimiento (034: withdrawal_requests). El plazo
 * legal corre: los que siguen "recibidos" con más de 3 días se marcan.
 */

interface Pedido {
  id: string;
  code: string;
  full_name: string;
  email: string;
  subject: 'business_plan' | 'plus' | 'other';
  detail: string | null;
  status: 'received' | 'done' | 'rejected';
  created_at: string;
  resolved_at: string | null;
}

const ASUNTO: Record<Pedido['subject'], string> = {
  business_plan: 'Plan de negocio',
  plus: 'Pintó Plus',
  other: 'Otro',
};

const ESTADO: Record<Pedido['status'], { label: string; cls: string }> = {
  received: { label: 'Recibido', cls: 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300' },
  done: { label: 'Resuelto', cls: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300' },
  rejected: { label: 'Rechazado', cls: 'bg-subtle text-muted' },
};

const TRES_DIAS = 3 * 86_400_000;

export function Arrepentimientos() {
  const qc = useQueryClient();
  const [err, setErr] = useState('');

  const q = useQuery({
    queryKey: ['admin', 'withdrawals'],
    queryFn: () => sbList<Pedido>(supabase
      .from('withdrawal_requests')
      .select('id, code, full_name, email, subject, detail, status, created_at, resolved_at')
      .order('created_at', { ascending: false })
      .limit(100)),
  });

  const resolver = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'done' | 'rejected' }) => {
      const rows = await sb(supabase.from('withdrawal_requests')
        .update({ status, resolved_at: new Date().toISOString() })
        .eq('id', id)
        .select('id'));
      if (!rows?.length) throw new Error('No se pudo actualizar el pedido');
    },
    onMutate: () => setErr(''),
    onSuccess: () => void exito(),
    onError: (e: Error) => { void hapticError(); setErr(e.message); },
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin', 'withdrawals'] }),
  });

  const pendientes = q.data?.filter((p) => p.status === 'received').length ?? 0;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        Pedidos de revocación (10 días corridos desde la contratación). Respondé por mail y marcalos acá.
        {pendientes > 0 && <> · <b className="text-ink">{pendientes} sin resolver</b></>}
      </p>
      {err && (
        <p role="alert" className="text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2 break-words">⚠️ {err}</p>
      )}
      <QueryState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={!q.data?.length}
        onRetry={() => { void q.refetch(); }}
        isRetrying={q.isFetching}
        emptyIcon="📭"
        emptyTitle="No hay pedidos de arrepentimiento"
      >
        <div className="space-y-3">
          {q.data?.map((p) => {
            const atrasado = p.status === 'received' && Date.now() - new Date(p.created_at).getTime() > TRES_DIAS;
            return (
              <div key={p.id}
                className={`bg-surface rounded-xl border shadow-sm p-4 ${atrasado ? 'border-red-400 ring-1 ring-red-400/40' : 'border-line'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-bold text-ink selectable">{p.code}</p>
                    <p className="text-xs text-faint">{new Date(p.created_at).toLocaleString('es-AR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>
                  </div>
                  <span className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${ESTADO[p.status].cls}`}>{ESTADO[p.status].label}</span>
                </div>
                {atrasado && (
                  <p className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-300">
                    <AlertTriangle size={14} aria-hidden /> Más de 3 días sin resolver
                  </p>
                )}
                <div className="mt-2 text-sm space-y-0.5">
                  <p className="font-medium text-ink break-words">{p.full_name}</p>
                  <a href={`mailto:${p.email}?subject=${encodeURIComponent(`Tu pedido de arrepentimiento ${p.code}`)}`}
                    className="text-brand-600 break-all">{p.email}</a>
                  <p className="text-xs text-muted">Contrató: <b className="text-ink-soft">{ASUNTO[p.subject] ?? p.subject}</b></p>
                  {p.detail && <p className="text-xs text-muted break-words whitespace-pre-wrap">{p.detail}</p>}
                  {p.resolved_at && (
                    <p className="text-xs text-faint">Cerrado el {new Date(p.resolved_at).toLocaleDateString('es-AR')}</p>
                  )}
                </div>
                {p.status === 'received' && (
                  <div className="flex gap-2 mt-3">
                    <button
                      onClick={() => resolver.mutate({ id: p.id, status: 'done' })}
                      disabled={resolver.isPending}
                      className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1 bg-green-500 text-white text-xs rounded-lg font-medium disabled:opacity-50"
                    ><Check size={14} aria-hidden /> Resuelto</button>
                    <button
                      onClick={() => { if (confirm(`¿Rechazar el pedido ${p.code}?`)) resolver.mutate({ id: p.id, status: 'rejected' }); }}
                      disabled={resolver.isPending}
                      className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1 bg-subtle text-muted text-xs rounded-lg font-medium disabled:opacity-50"
                    ><X size={14} aria-hidden /> Rechazado</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </QueryState>
    </div>
  );
}
