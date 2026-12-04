'use client';

import Link from 'next/link';
import { CalendarCheck, X, Clock, Users, QrCode } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';

export default function ReservasPage() {
  const { user, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();

  const { data: reservations, isLoading, error: queryError, refetch, isFetching } = useQuery({
    queryKey: ['my_reservations', user?.id],
    queryFn: async () => {
      if (!user) return [];
      const data = await sb(supabase
        .from('reservations')
        .select(`*, campaign:campaigns(id, title, short_description, starts_at, ends_at, business:businesses(name, address))`)
        .eq('user_id', user.id)
        .order('reserved_at', { ascending: false })
        .limit(50));
      return data ?? [];
    },
    enabled: !!user,
  });

  const cancelReservation = useMutation({
    mutationFn: async (id: string) => {
      // El error se ignoraba: la reserva seguía confirmada y la pantalla no
      // decía nada.
      const { error } = await supabase.from('reservations').update({ status: 'cancelled' }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['my_reservations'] });
      void queryClient.invalidateQueries({ queryKey: ['my_reservation'] });
    },
  });

  const cancelar = (id: string) => {
    if (!window.confirm('¿Cancelar esta reserva? El local libera tu lugar.')) return;
    cancelReservation.mutate(id);
  };

  const statusColors: Record<string, string> = {
    confirmed: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300',
    cancelled: 'bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300',
    completed: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300',
    no_show: 'bg-subtle text-muted',
  };
  const statusLabels: Record<string, string> = {
    confirmed: 'Confirmada',
    cancelled: 'Cancelada',
    completed: 'Completada',
    no_show: 'No asistió',
  };

  if (authLoading) return <PageSpinner />;

  if (!user) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <CalendarCheck size={48} className="text-gray-200 mb-4" />
      <p className="text-muted mb-3">Iniciá sesión para ver tus reservas</p>
      <Link href="/login" className="min-h-[44px] inline-flex items-center text-brand-500 font-medium">Iniciar sesión</Link>
    </div>
  );

  return (
    <div className="max-w-lg mx-auto pb-6">
      <header className="px-4 pt-6 pb-4">
        <h1 className="text-xl font-display font-bold">Mis reservas</h1>
      </header>

      <div className="px-4 space-y-3">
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
        ) : !reservations?.length ? (
          <div className="text-center py-16 text-faint">
            <CalendarCheck size={40} className="mx-auto mb-3 text-gray-200" />
            <p>No tenés reservas</p>
            <Link href="/" className="text-brand-500 text-sm font-medium mt-2 inline-block">Ver campañas</Link>
          </div>
        ) : (
          reservations.map((res: any) => {
            const campaign = res.campaign;
            const startDate = campaign ? new Date(campaign.starts_at) : null;
            return (
              <div key={res.id} className="bg-surface rounded-xl border border-line shadow-sm p-4">
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <Link href={`/campana?id=${res.campaign_id}`} className="font-semibold text-sm hover:text-brand-500">
                      {campaign?.title ?? 'Campaña'}
                    </Link>
                    <p className="text-xs text-muted mt-0.5">{campaign?.business?.name}</p>
                  </div>
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${statusColors[res.status]}`}>
                    {statusLabels[res.status]}
                  </span>
                </div>
                <div className="flex items-center gap-4 mt-2 text-xs text-faint">
                  {startDate && (
                    <span className="flex items-center gap-0.5">
                      <Clock size={11} />
                      {startDate.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  )}
                  <span className="flex items-center gap-0.5">
                    <Users size={11} />
                    {res.party_size} pers.
                  </span>
                </div>
                {res.status === 'confirmed' && (
                  <div className="mt-3 flex items-center gap-2">
                    {/* Nada enlazaba al QR: la pantalla existía pero no había forma de llegar. */}
                    <Link
                      href={`/reservas/qr?id=${res.id}`}
                      className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 bg-brand-500 text-white text-sm font-semibold rounded-xl active:scale-95 transition"
                    >
                      <QrCode size={16} /> Ver QR
                    </Link>
                    <button
                      onClick={() => cancelar(res.id)}
                      disabled={cancelReservation.isPending && cancelReservation.variables === res.id}
                      className="min-h-[44px] px-3 text-xs text-red-500 font-medium flex items-center gap-1 disabled:opacity-50"
                    >
                      <X size={12} />
                      {cancelReservation.isPending && cancelReservation.variables === res.id ? 'Cancelando...' : 'Cancelar reserva'}
                    </button>
                  </div>
                )}
                {cancelReservation.isError && cancelReservation.variables === res.id && (
                  <p role="alert" className="mt-2 text-xs text-red-500">
                    No se pudo cancelar: {(cancelReservation.error as Error)?.message ?? 'probá de nuevo'}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
