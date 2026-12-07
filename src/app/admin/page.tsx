'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Shield, Store, Megaphone, Star, Check, X, ChevronRight } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { sb } from '@/lib/sb';
import { QueryState } from '@/components/shared/QueryState';
import { error as hapticError } from '@/lib/haptics';
import { Ingresos } from '@/components/admin/Ingresos';
import { Errores } from '@/components/admin/Errores';
import { Arrepentimientos } from '@/components/admin/Arrepentimientos';

// "Verificaciones" se sacó: la verificación de identidad deja de existir en
// el producto ("verificado" pasa a ser "tiene plan pago", y eso se maneja
// por otro lado).
type Tab = 'earnings' | 'businesses' | 'campaigns' | 'reports' | 'withdrawals' | 'errors' | 'stats';
const TABS: Tab[] = ['earnings', 'businesses', 'campaigns', 'reports', 'withdrawals', 'errors', 'stats'];
const TAB_LABELS: Record<Tab, string> = {
  earnings: 'Ingresos',
  businesses: 'Negocios',
  campaigns: 'Campañas',
  reports: 'Reportes',
  withdrawals: 'Arrepentimientos',
  errors: 'Errores',
  stats: 'Métricas',
};

const TARGET_LABEL: Record<string, string> = {
  business: 'negocio',
  plan: 'plan',
  user: 'usuario',
  photo: 'foto',
};

// Con artículo: "reportó a un usuario", no "reportó un user".
const TARGET_ARTICLE: Record<string, string> = {
  business: 'un',
  plan: 'un',
  user: 'a un',
  photo: 'una',
};

const REASON_LABEL: Record<string, string> = {
  inappropriate: 'Contenido inapropiado',
  harassment: 'Acoso o amenazas',
  spam: 'Spam o publicidad',
  fake: 'Falso',
  dangerous: 'Actividad peligrosa',
  other: 'Otro motivo',
};

/** Conteo sin bajar filas: head:true. Antes `count: 'exact'` traía todo. */
async function countOf(q: PromiseLike<{ count: number | null; error: { message: string } | null }>) {
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

interface ReportTarget { label: string; href: string | null }

export default function AdminDashboard() {
  const { role } = useAuth();
  const isAdmin = role === 'admin';
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('earnings');
  const [actionError, setActionError] = useState('');

  const { data: businessStats } = useQuery({
    queryKey: ['admin_biz_stats'],
    queryFn: async () => {
      const [total, pending, active, suspended] = await Promise.all([
        countOf(supabase.from('businesses').select('id', { count: 'exact', head: true })),
        countOf(supabase.from('businesses').select('id', { count: 'exact', head: true }).eq('status', 'pending')),
        countOf(supabase.from('businesses').select('id', { count: 'exact', head: true }).eq('status', 'active')),
        countOf(supabase.from('businesses').select('id', { count: 'exact', head: true }).eq('status', 'suspended')),
      ]);
      return { total, pending, active, suspended };
    },
    enabled: isAdmin,
  });

  const { data: campaignStats } = useQuery({
    queryKey: ['admin_camp_stats'],
    queryFn: async () => {
      const [total, active, featured] = await Promise.all([
        countOf(supabase.from('campaigns').select('id', { count: 'exact', head: true })),
        countOf(supabase.from('campaigns').select('id', { count: 'exact', head: true }).eq('status', 'active')),
        countOf(supabase.from('campaigns').select('id', { count: 'exact', head: true }).eq('is_featured', true)),
      ]);
      return { total, active, featured };
    },
    enabled: isAdmin,
  });

  /**
   * Reportes pendientes, con lo reportado a la vista.
   *
   * Antes se listaban los últimos 50 de cualquier estado: los resueltos
   * empujaban afuera a los pendientes, que son los únicos que piden una
   * decisión. Y solo decía "reportó un plan", sin decir cuál ni dejar
   * abrirlo para revisarlo.
   */
  const reportsQuery = useQuery({
    queryKey: ['admin_reports'],
    queryFn: async () => {
      const rows = (await sb(supabase.from('user_reports')
        .select('*, reporter:profiles!reporter_id(full_name)')
        .eq('status', 'pending')
        .order('created_at', { ascending: true })
        .limit(50))) ?? [];

      const idsOf = (t: string) => Array.from(new Set(rows.filter((r: any) => r.target_type === t).map((r: any) => r.target_id as string)));
      const [bizIds, userIds, planIds] = [idsOf('business'), idsOf('user'), idsOf('plan')];
      const [bizs, users, plans] = await Promise.all([
        bizIds.length ? sb(supabase.from('businesses').select('id, name, slug').in('id', bizIds)) : Promise.resolve([]),
        userIds.length ? sb(supabase.from('profiles').select('id, full_name').in('id', userIds)) : Promise.resolve([]),
        planIds.length ? sb(supabase.from('social_plans').select('id, title').in('id', planIds)) : Promise.resolve([]),
      ]);

      const targets = new Map<string, ReportTarget>();
      (bizs ?? []).forEach((b: any) => targets.set(`business:${b.id}`, { label: b.name, href: `/local?slug=${encodeURIComponent(b.slug)}` }));
      (users ?? []).forEach((u: any) => targets.set(`user:${u.id}`, { label: u.full_name ?? 'Usuario', href: `/perfil/ver?id=${u.id}` }));
      (plans ?? []).forEach((pl: any) => targets.set(`plan:${pl.id}`, { label: pl.title ?? 'Plan', href: `/planes/detalle?id=${pl.id}` }));

      return rows.map((r: any) => ({
        ...r,
        target: targets.get(`${r.target_type}:${r.target_id}`)
          ?? {
            // Las fotos no tienen pantalla propia; el resto, si no aparece,
            // es porque se borró.
            label: r.target_type === 'photo'
              ? `Foto ${String(r.target_id).slice(0, 8)}…`
              : `${TARGET_LABEL[r.target_type] ?? r.target_type} ${String(r.target_id).slice(0, 8)}… (ya no existe)`,
            href: null,
          },
      }));
    },
    enabled: isAdmin && tab === 'reports',
  });
  const reports = reportsQuery.data;

  const { data: businesses } = useQuery({
    queryKey: ['admin_businesses'],
    queryFn: async () => {
      const data = await sb(supabase
        .from('businesses')
        .select('*, category:business_categories(name, icon, kind, slug, catalog_label, booking_label), owner:profiles!owner_user_id(full_name, role)')
        // Los ocultados por denuncias primero: con el alta automática, es lo
        // único de esta pestaña que pide una decisión.
        .order('status', { ascending: true })
        .order('created_at', { ascending: false })
        .limit(50));
      return data ?? [];
    },
    enabled: isAdmin && tab === 'businesses',
  });

  const { data: campaigns } = useQuery({
    queryKey: ['admin_campaigns'],
    queryFn: async () => {
      const data = await sb(supabase
        .from('campaigns')
        .select('*, business:businesses(name)')
        .order('created_at', { ascending: false })
        .limit(50));
      return data ?? [];
    },
    enabled: isAdmin && tab === 'campaigns',
  });

  // Todas las acciones verifican que se haya escrito algo (.select()):
  // antes el error se descartaba y, si RLS o un trigger lo frenaban, el
  // botón "funcionaba" sin cambiar nada.
  const onActionError = (err: any) => { void hapticError(); setActionError(err?.message ?? 'No se pudo completar la acción'); };

  const updateBizStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const rows = await sb(supabase.from('businesses').update({ status }).eq('id', id).select('id'));
      if (!rows?.length) throw new Error('No se pudo cambiar el estado del negocio');
    },
    onMutate: () => setActionError(''),
    onError: onActionError,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['admin_businesses'] });
      queryClient.invalidateQueries({ queryKey: ['admin_biz_stats'] });
    },
  });

  const toggleFeatured = useMutation({
    mutationFn: async ({ id, current }: { id: string; current: boolean }) => {
      const rows = await sb(supabase.from('campaigns').update({ is_featured: !current }).eq('id', id).select('id'));
      if (!rows?.length) throw new Error('No se pudo cambiar el destacado');
    },
    onMutate: () => setActionError(''),
    onError: onActionError,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['admin_campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['admin_camp_stats'] });
    },
  });

  const resolveReport = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'resolved' | 'dismissed' }) => {
      const rows = await sb(supabase.from('user_reports').update({ status }).eq('id', id).select('id'));
      if (!rows?.length) throw new Error('No se pudo actualizar el reporte');
    },
    onMutate: () => setActionError(''),
    onError: onActionError,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['admin_reports'] }),
  });

  if (role !== 'admin') {
    return (
      <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <Shield size={48} className="text-gray-200 mb-4" />
        <p className="text-muted">No tenés permisos de administrador</p>
        <Link href="/" className="text-brand-500 font-medium mt-3">Volver</Link>
      </div>
    );
  }

  const statusColors: Record<string, string> = {
    pending: 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300',
    active: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300',
    suspended: 'bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300',
    rejected: 'bg-subtle text-muted',
  };

  return (
    <div className="max-w-2xl mx-auto pb-6">
      <header className="px-4 pt-6 pb-4">
        <div className="flex items-center gap-2 mb-1">
          <Shield size={20} className="text-red-500" />
          <h1 className="text-xl font-display font-bold">Admin Panel</h1>
        </div>
        <p className="text-sm text-muted">Gestión de la plataforma Pintó</p>
      </header>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3 px-4 pb-4">
        <div className="bg-surface rounded-xl border border-line p-3 text-center shadow-sm">
          <Store size={18} className="mx-auto text-accent-400 mb-1" />
          <p className="text-lg font-bold">{businessStats?.total ?? 0}</p>
          <p className="text-[0.65rem] text-faint">Negocios</p>
        </div>
        <div className="bg-surface rounded-xl border border-line p-3 text-center shadow-sm">
          <Megaphone size={18} className="mx-auto text-brand-400 mb-1" />
          <p className="text-lg font-bold">{campaignStats?.active ?? 0}</p>
          <p className="text-[0.65rem] text-faint">Campañas activas</p>
        </div>
        <div className="bg-surface rounded-xl border border-line p-3 text-center shadow-sm">
          <Star size={18} className="mx-auto text-yellow-400 mb-1" />
          <p className="text-lg font-bold">{campaignStats?.featured ?? 0}</p>
          <p className="text-[0.65rem] text-faint">Destacadas</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-4 pb-4 overflow-x-auto no-scrollbar">
        {TABS.map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            aria-pressed={tab === t}
            className={`shrink-0 min-h-[44px] px-4 py-2 rounded-full text-sm font-medium transition ${
              tab === t ? 'bg-gray-900 text-white' : 'bg-subtle text-muted'
            }`}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      <div className="px-4 space-y-3">
        {actionError && (
          <p role="alert" className="text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2 break-words">⚠️ {actionError}</p>
        )}
        {tab === 'businesses' && businesses?.map((b: any) => (
          <div key={b.id} className="bg-surface rounded-xl border border-line shadow-sm p-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-semibold text-sm flex items-center gap-1">
                  {b.category?.icon} {b.name}
                  {b.is_verified && <span className="text-blue-500">✔</span>}
                </h3>
                <p className="text-xs text-muted">Dueño: {b.owner?.full_name ?? 'N/A'}</p>
                <p className="text-xs text-faint">{b.address}</p>
              </div>
              <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${statusColors[b.status]}`}>{b.status}</span>
            </div>
            <div className="flex gap-2 mt-3">
              {/*
                Desde 020 el rol acá dejó de ser el de portero y pasó a ser el
                de excepción: los negocios se publican solos y se ocultan
                solos si varias personas los denuncian. Lo que queda es
                revisar esos casos y devolverlos si la denuncia era infundada.
              */}
              {b.status === 'suspended' && (
                <>
                  <button onClick={() => updateBizStatus.mutate({ id: b.id, status: 'active' })} disabled={updateBizStatus.isPending} className="flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300">
                    <Check size={12} /> Restablecer
                  </button>
                  <button onClick={() => { if (confirm(`¿Rechazar definitivamente "${b.name}"?`)) updateBizStatus.mutate({ id: b.id, status: 'rejected' }); }} disabled={updateBizStatus.isPending} className="flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300">
                    <X size={12} /> Rechazar definitivo
                  </button>
                </>
              )}
              {(b.status === 'active' || b.status === 'pending') && (
                <button onClick={() => { if (confirm(`¿Ocultar "${b.name}"?`)) updateBizStatus.mutate({ id: b.id, status: 'suspended' }); }} disabled={updateBizStatus.isPending} className="flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300">
                  Ocultar
                </button>
              )}
              {b.status === 'rejected' && (
                <button onClick={() => updateBizStatus.mutate({ id: b.id, status: 'active' })} disabled={updateBizStatus.isPending} className="flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300">
                  <Check size={12} /> Restablecer
                </button>
              )}
            </div>
          </div>
        ))}

        {tab === 'campaigns' && campaigns?.map((c: any) => (
          <div key={c.id} className="bg-surface rounded-xl border border-line shadow-sm p-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-semibold text-sm">{c.title}</h3>
                <p className="text-xs text-muted">{c.business?.name} · {c.type}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${statusColors[c.status] ?? 'bg-subtle text-muted'}`}>{c.status}</span>
              </div>
            </div>
            <div className="flex gap-2 mt-3">
              <button
                onClick={() => toggleFeatured.mutate({ id: c.id, current: c.is_featured })}
                disabled={toggleFeatured.isPending}
                className={`flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full ${
                  c.is_featured ? 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300' : 'bg-subtle text-muted'
                }`}
              >
                <Star size={12} className={c.is_featured ? 'fill-yellow-500' : ''} />
                {c.is_featured ? 'Destacado' : 'Destacar'}
              </button>
            </div>
          </div>
        ))}

        {tab === 'earnings' && <Ingresos />}
        {tab === 'withdrawals' && <Arrepentimientos />}
        {tab === 'errors' && <Errores />}

        {tab === 'stats' && (
          <div className="space-y-4">
            <div className="bg-surface rounded-xl border border-line shadow-sm p-4">
              <h3 className="font-semibold text-sm mb-3">Resumen de negocios</h3>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted">Total</span><span className="font-medium">{businessStats?.total}</span></div>
                <div className="flex justify-between"><span className="text-muted">Activos</span><span className="font-medium text-green-600">{businessStats?.active}</span></div>
                <div className="flex justify-between"><span className="text-muted">Pendientes</span><span className="font-medium text-yellow-600">{businessStats?.pending}</span></div>
                <div className="flex justify-between"><span className="text-muted">Ocultos por denuncias</span><span className="font-medium text-red-500">{businessStats?.suspended}</span></div>
              </div>
            </div>
            <div className="bg-surface rounded-xl border border-line shadow-sm p-4">
              <h3 className="font-semibold text-sm mb-3">Resumen de campañas</h3>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted">Total</span><span className="font-medium">{campaignStats?.total}</span></div>
                <div className="flex justify-between"><span className="text-muted">Activas</span><span className="font-medium text-green-600">{campaignStats?.active}</span></div>
                <div className="flex justify-between"><span className="text-muted">Destacadas</span><span className="font-medium text-yellow-600">{campaignStats?.featured}</span></div>
              </div>
            </div>
          </div>
        )}

        {tab === 'reports' && (
          <div className="space-y-3">
            {reportsQuery.isLoading || reportsQuery.error ? (
              <QueryState isLoading={reportsQuery.isLoading} error={reportsQuery.error} onRetry={() => { void reportsQuery.refetch(); }} isRetrying={reportsQuery.isFetching}>{null}</QueryState>
            ) : !reports?.length ? (
              <p className="text-center py-10 text-faint text-sm">No hay reportes pendientes 🎉</p>
            ) : reports.map((r: any) => (
              <div key={r.id} className="bg-surface rounded-xl border border-line shadow-sm p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300">pendiente</span>
                  <span className="text-xs text-faint">{new Date(r.created_at).toLocaleDateString('es-AR')}</span>
                </div>
                <p className="text-sm break-words">
                  <span className="font-medium">{r.reporter?.full_name ?? 'Alguien'}</span> reportó {TARGET_ARTICLE[r.target_type] ?? 'un'} {TARGET_LABEL[r.target_type] ?? r.target_type}:
                </p>
                {r.target.href ? (
                  <Link href={r.target.href} className="mt-1 flex items-center gap-1 min-h-[44px] text-sm font-semibold text-brand-600 break-words">
                    {r.target.label} <ChevronRight size={14} className="shrink-0" />
                  </Link>
                ) : (
                  <p className="mt-1 text-sm text-muted break-words">{r.target.label}</p>
                )}
                <p className="text-xs text-red-500 mt-1">🚩 {REASON_LABEL[r.reason] ?? r.reason}</p>
                {r.description && <p className="text-xs text-muted mt-1 break-words">{r.description}</p>}
                <div className="flex gap-2 mt-3">
                  <button
                    onClick={() => resolveReport.mutate({ id: r.id, status: 'resolved' })}
                    disabled={resolveReport.isPending}
                    className="flex-1 min-h-[44px] bg-green-500 text-white text-xs rounded-lg font-medium disabled:opacity-50"
                  >✅ Resolver</button>
                  <button
                    onClick={() => resolveReport.mutate({ id: r.id, status: 'dismissed' })}
                    disabled={resolveReport.isPending}
                    className="flex-1 min-h-[44px] bg-subtle text-muted text-xs rounded-lg font-medium disabled:opacity-50"
                  >❌ Descartar</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
