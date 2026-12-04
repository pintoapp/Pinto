'use client';

import { useState } from 'react';
import { ArrowLeft, Check, X, Users, Clock } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { useMyBusiness } from '@/lib/business';
import { exito, error as hapticError } from '@/lib/haptics';

const STATUS_LABEL: Record<string, string> = {
  confirmed: 'Pendiente',
  cancelled: 'Cancelada',
  completed: 'Asistió',
  no_show: 'No vino',
};

export default function NegocioReservasPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState('');

  const { business, isLoading: loadingBusiness, error: businessError } = useMyBusiness();

  const { data: reservations, isLoading: loadingReservations, error: reservationsError, refetch, isFetching } = useQuery({
    queryKey: ['business_reservations', business?.id],
    queryFn: async () => {
      // Un solo viaje: el !inner filtra por negocio del lado del server.
      // Antes bajaba primero todos los ids de campañas y los mandaba en un
      // IN() que crecía con cada promo.
      const data = await sb(supabase
        .from('reservations')
        .select(`*, campaign:campaigns!inner(title, business_id), profile:profiles(full_name)`)
        .eq('campaign.business_id', business!.id)
        .order('reserved_at', { ascending: false })
        .limit(50));
      return data ?? [];
    },
    enabled: !!business,
  });

  const isLoading = loadingBusiness || (!!business && loadingReservations);
  const queryError = businessError ?? reservationsError;

  /**
   * "Completar" pasa por confirm_reservation_attendance (023), igual que el
   * panel: mismo bloqueo, misma regla de "solo si sigue pendiente". Acá no
   * se pide importe (queda en 0: no registra ingreso). "No vino" es un
   * UPDATE filtrado por estado. Antes ambos descartaban el error.
   */
  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'completed' | 'no_show' }) => {
      if (status === 'completed') {
        const { data, error } = await supabase.rpc('confirm_reservation_attendance', { p_reservation_id: id, p_amount_per_person: 0 });
        if (error) throw error;
        const res = data as { ok: boolean; error?: string };
        if (!res.ok) throw new Error(res.error ?? 'No se pudo completar la reserva');
        return;
      }
      const rows = await sb(supabase.from('reservations').update({ status }).eq('id', id).eq('status', 'confirmed').select('id'));
      if (!rows?.length) throw new Error('La reserva ya no estaba pendiente');
    },
    onMutate: () => setActionError(''),
    onSuccess: () => { void exito(); },
    onError: (err: any) => { void hapticError(); setActionError(err?.message ?? 'No se pudo actualizar la reserva'); },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['business_reservations'] });
      queryClient.invalidateQueries({ queryKey: ['pending_reservations'] });
      queryClient.invalidateQueries({ queryKey: ['business_stats'] });
    },
  });

  const statusColors: Record<string, string> = {
    confirmed: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300',
    cancelled: 'bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300',
    completed: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300',
    no_show: 'bg-subtle text-muted',
  };

  return (
    <div className="max-w-lg mx-auto pb-6">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => router.push('/negocio')} aria-label="Volver al panel" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <h1 className="text-lg font-display font-bold">Reservas recibidas</h1>
      </header>

      <div className="px-4 space-y-3">
        {actionError && (
          <p role="alert" className="text-xs text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2 break-words">⚠️ {actionError}</p>
        )}
        {isLoading ? (
          <PageSpinner fullScreen={false} />
        ) : queryError ? (
          <div className="text-center py-16 px-6">
            <p className="text-4xl mb-3">😕</p>
            <p className="text-ink-soft font-medium">No se pudo cargar</p>
            <p className="text-xs text-faint mt-1 break-words">
              {queryError instanceof Error ? queryError.message : 'Algo salió mal'}
            </p>
            <button onClick={() => refetch()} disabled={isFetching}
              className="mt-4 px-5 py-2.5 bg-brand-500 text-white rounded-xl font-medium text-sm disabled:opacity-50 active:scale-95 transition">
              {isFetching ? 'Reintentando...' : 'Reintentar'}
            </button>
          </div>
        ) : !business ? (
          <div className="text-center py-16 text-faint">
            <p className="text-4xl mb-3">🏪</p>
            <p>Todavía no creaste tu negocio</p>
          </div>
        ) : !reservations?.length ? (
          <div className="text-center py-16 text-faint">
            <p className="text-4xl mb-3">📋</p>
            <p>No hay reservas todavía</p>
          </div>
        ) : (
          reservations.map((r: any) => (
            <div key={r.id} className="bg-surface rounded-xl border border-line shadow-sm p-4">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-semibold text-sm">{r.profile?.full_name ?? 'Usuario'}</p>
                  <p className="text-xs text-muted">{r.campaign?.title}</p>
                  <div className="flex items-center gap-3 mt-1 text-xs text-faint">
                    <span className="flex items-center gap-0.5"><Users size={11} /> {r.party_size} pers.</span>
                    <span className="flex items-center gap-0.5"><Clock size={11} /> {new Date(r.reserved_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                </div>
                <span className={`text-xs font-medium px-2 py-0.5 rounded-full shrink-0 ${statusColors[r.status]}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
              </div>
              {r.status === 'confirmed' && (
                <div className="flex gap-2 mt-3">
                  <button onClick={() => updateStatus.mutate({ id: r.id, status: 'completed' })} disabled={updateStatus.isPending} className="flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300">
                    <Check size={12} /> Completar
                  </button>
                  <button onClick={() => { if (confirm('¿Marcar que no vino?')) updateStatus.mutate({ id: r.id, status: 'no_show' }); }} disabled={updateStatus.isPending} className="flex items-center gap-1 min-h-[44px] disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-full bg-subtle text-muted">
                    <X size={12} /> No asistió
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
