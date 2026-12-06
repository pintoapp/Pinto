'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { QueryState } from '@/components/shared/QueryState';

/**
 * Lo que se rompió en los teléfonos en los últimos 7 días (034:
 * client_errors_summary), agrupado por mensaje. Lo manda src/lib/errorReport.ts.
 * Los errores se borran solos a los 30 días.
 */

interface ErrorAgrupado {
  message: string;
  total: number;
  users: number;
  last_at: string;
  route: string | null;
  stack: string | null;
  user_agent: string | null;
}

function hace(iso: string): string {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'recién';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  return new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function Errores() {
  const q = useQuery({
    queryKey: ['admin', 'client_errors', 7],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('client_errors_summary', { p_days: 7 });
      if (error) throw new Error(error.message);
      return (data ?? []) as ErrorAgrupado[];
    },
  });

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Últimos 7 días, agrupados por mensaje. Se borran solos a los 30 días.</p>
      <QueryState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={!q.data?.length}
        onRetry={() => { void q.refetch(); }}
        isRetrying={q.isFetching}
        emptyIcon="🎉"
        emptyTitle="Sin errores en la semana"
      >
        <div className="space-y-3">
          {q.data?.map((e) => <FilaError key={e.message} e={e} />)}
        </div>
      </QueryState>
    </div>
  );
}

function FilaError({ e }: { e: ErrorAgrupado }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <div className="bg-surface rounded-xl border border-line shadow-sm p-4">
      <p className="text-sm font-medium text-ink break-words">{e.message}</p>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        <span><b className="text-ink">{Number(e.total)}</b> {Number(e.total) === 1 ? 'vez' : 'veces'}</span>
        <span><b className="text-ink">{Number(e.users)}</b> {Number(e.users) === 1 ? 'usuario' : 'usuarios'}</span>
        <span>{hace(e.last_at)}</span>
        {e.route && <span className="font-mono break-all">{e.route}</span>}
      </div>
      {(e.stack || e.user_agent) && (
        <>
          <button
            onClick={() => setAbierto((v) => !v)}
            aria-expanded={abierto}
            className="mt-2 min-h-[44px] inline-flex items-center gap-1 text-xs font-semibold text-brand-600"
          >
            <ChevronDown size={14} className={`transition ${abierto ? 'rotate-180' : ''}`} aria-hidden />
            {abierto ? 'Ocultar detalle' : 'Ver detalle'}
          </button>
          {abierto && (
            <div className="space-y-2">
              {e.user_agent && (
                <p className="text-[0.7rem] text-muted break-words"><b>Navegador:</b> {e.user_agent}</p>
              )}
              {e.stack && (
                <pre className="text-[0.65rem] leading-snug bg-subtle text-ink-soft rounded-lg p-2 overflow-x-auto whitespace-pre-wrap break-words selectable max-h-72">
                  {e.stack}
                </pre>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
