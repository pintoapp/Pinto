'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Users, Calendar, ChevronRight, Plus } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery } from '@tanstack/react-query';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';

/** Planes por tanda en cada pestaña. */
const MIS_PLANES_PAGE = 30;

export default function MisPlanesPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'created' | 'joined'>('created');
  const [tope, setTope] = useState(MIS_PLANES_PAGE);

  // "Ver más" conserva la lista mientras carga, pero nunca entre cuentas:
  // el placeholder de otra sesión mostraría planes ajenos por un instante.
  const mismoUsuario = <T,>(prev: T | undefined, prevQuery?: { queryKey: readonly unknown[] }) =>
    prevQuery?.queryKey[1] === user?.id ? prev : undefined;

  // El id del usuario va en la key: sin él, al cerrar sesión y entrar con
  // otra cuenta se servían del caché los planes de la cuenta anterior.
  // Las invalidaciones por prefijo (['my_created_plans']) siguen andando.
  const created = useQuery({
    queryKey: ['my_created_plans', user?.id, tope],
    queryFn: async () => {
      if (!user) return [];
      const data = await sb(supabase.from('social_plans').select(`*,
        campaign:campaigns(title, business:businesses(name))`)
        .eq('creator_id', user.id).order('plan_date', { ascending: false })
        .limit(tope));
      return data ?? [];
    },
    enabled: !!user && tab === 'created',
    placeholderData: mismoUsuario,
  });

  const joined = useQuery({
    queryKey: ['my_joined_plans', user?.id, tope],
    queryFn: async () => {
      if (!user) return [];
      // Con límite: los ids van en la URL del .in(); cientos de uuids
      // pasaban el largo máximo de URL y la consulta fallaba entera.
      const memberRows = await sb(supabase.from('social_plan_members').select('plan_id')
        .eq('user_id', user.id).neq('role', 'creator')
        .order('joined_at', { ascending: false })
        .limit(tope));
      if (!memberRows?.length) return [];
      const planIds = memberRows.map((m: any) => m.plan_id);
      const data = await sb(supabase.from('social_plans').select(`*, creator:profiles!creator_id(full_name),
        campaign:campaigns(title)`)
        .in('id', planIds).order('plan_date', { ascending: false }));
      return data ?? [];
    },
    enabled: !!user && tab === 'joined',
    placeholderData: mismoUsuario,
  });

  const activa = tab === 'created' ? created : joined;
  const plans = activa.data;
  const isLoading = activa.isLoading;
  const hayMas = (plans?.length ?? 0) >= tope;

  if (!user) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <Users size={48} className="text-gray-200 mb-4" />
      <p className="text-muted mb-3">Iniciá sesión para ver tus planes</p>
      <Link href="/login" className="text-brand-500 font-medium">Iniciar sesión</Link>
    </div>
  );

  const statusBadge: Record<string, string> = {
    open: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300',
    full: 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300',
    closed: 'bg-subtle text-muted',
    cancelled: 'bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300',
  };

  return (
    <div className="max-w-lg mx-auto pb-6">
      <header className="px-4 pt-6 pb-3 flex items-center justify-between">
        <h1 className="text-xl font-display font-bold">Mis planes</h1>
        <Link href="/planes/crear" aria-label="Crear plan" className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-brand-500 text-white rounded-xl"><Plus size={18} /></Link>
      </header>

      <div className="flex gap-1 px-4 pb-3">
        <button onClick={() => { setTab('created'); setTope(MIS_PLANES_PAGE); }}
          className={`px-4 min-h-[44px] rounded-full text-sm font-medium transition ${tab === 'created' ? 'bg-gray-900 text-white' : 'bg-subtle text-muted'}`}>
          Creados
        </button>
        <button onClick={() => { setTab('joined'); setTope(MIS_PLANES_PAGE); }}
          className={`px-4 min-h-[44px] rounded-full text-sm font-medium transition ${tab === 'joined' ? 'bg-gray-900 text-white' : 'bg-subtle text-muted'}`}>
          Unidos
        </button>
      </div>

      <div className="px-4 space-y-3">
        {isLoading ? (
          <PageSpinner fullScreen={false} />
        ) : activa.isError && !plans ? (
          <div className="text-center py-16">
            <p className="text-muted mb-3">No se pudieron cargar tus planes.</p>
            <button onClick={() => void activa.refetch()} disabled={activa.isFetching}
              className="min-h-[44px] px-5 rounded-xl bg-brand-500 text-white font-medium text-sm disabled:opacity-50">
              {activa.isFetching ? 'Reintentando...' : 'Reintentar'}
            </button>
          </div>
        ) : !plans?.length ? (
          <div className="text-center py-16 text-faint">
            <Users size={40} className="mx-auto mb-3 text-gray-200" />
            <p>No tenés planes {tab === 'created' ? 'creados' : 'unidos'}</p>
          </div>
        ) : (
          plans.map((p: any) => (
            <Link key={p.id} href={`/planes/detalle?id=${p.id}`}
              className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-sm truncate">{p.title}</h3>
                  <span className={`text-[0.6rem] font-medium px-2 py-0.5 rounded-full shrink-0 ${statusBadge[p.status]}`}>{p.status}</span>
                </div>
                <div className="flex items-center gap-3 mt-1 text-xs text-faint">
                  <span className="flex items-center gap-0.5"><Calendar size={11} />
                    {new Date(p.plan_date + 'T00:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}
                  </span>
                  <span className="flex items-center gap-0.5"><Users size={11} /> {p.members_count ?? 0}/{p.max_members}</span>
                  {p.campaign && <span className="text-accent-500 truncate">📢 {p.campaign.title}</span>}
                </div>
              </div>
              <ChevronRight size={16} className="text-faint shrink-0" />
            </Link>
          ))
        )}
        {!isLoading && hayMas && (
          <button
            onClick={() => setTope(t => t + MIS_PLANES_PAGE)}
            disabled={activa.isFetching}
            className="w-full min-h-[44px] text-sm font-medium text-muted bg-surface border border-line rounded-xl disabled:opacity-50"
          >
            {activa.isFetching ? 'Cargando...' : 'Ver más planes'}
          </button>
        )}
      </div>
    </div>
  );
}
