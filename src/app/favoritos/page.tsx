'use client';

import Link from 'next/link';
import { Heart, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';

export default function FavoritosPage() {
  const { user, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();

  const { data: favorites, isLoading, error: queryError, refetch, isFetching } = useQuery({
    queryKey: ['favorites', user?.id],
    queryFn: async () => {
      if (!user) return [];
      const data = await sb(supabase
        .from('favorites')
        .select(`*, campaign:campaigns(id, title, short_description, type, starts_at, business:businesses(name)),
                    business:businesses(id, name, slug, address, category:business_categories(name, icon, kind, slug, catalog_label, booking_label))`)
        .eq('user_id', user.id)
        .order('created_at', { ascending: false }));
      return data ?? [];
    },
    enabled: !!user,
  });

  const removeFav = useMutation({
    mutationFn: async (favId: string) => {
      // El error se ignoraba: el favorito no se borraba y nadie decía nada.
      const { error } = await supabase.from('favorites').delete().eq('id', favId);
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['favorite'] });
    },
  });

  // Mientras la sesión carga, `user` es null: sin esto se mostraba
  // "Iniciá sesión" un instante a alguien que ya estaba logueado.
  if (authLoading) return <PageSpinner />;

  if (!user) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <Heart size={48} className="text-gray-200 mb-4" />
      <p className="text-muted mb-3">Iniciá sesión para ver tus favoritos</p>
      <Link href="/login" className="min-h-[44px] inline-flex items-center text-brand-500 font-medium">Iniciar sesión</Link>
    </div>
  );

  return (
    <div className="max-w-lg mx-auto pb-6">
      <header className="px-4 pt-6 pb-4">
        <h1 className="text-xl font-display font-bold">Favoritos</h1>
        <p className="text-sm text-muted">{favorites?.length || 0} guardados</p>
      </header>

      <div className="px-4 space-y-3">
        {removeFav.isError && (
          <p role="alert" className="text-xs text-red-500 text-center">
            No se pudo quitar el favorito: {(removeFav.error as Error)?.message ?? 'probá de nuevo'}
          </p>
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
        ) : !favorites?.length ? (
          <div className="text-center py-16 text-faint">
            <Heart size={40} className="mx-auto mb-3 text-gray-200" />
            <p>Todavía no guardaste favoritos</p>
            <Link href="/" className="text-brand-500 text-sm font-medium mt-2 inline-block">Explorar campañas</Link>
          </div>
        ) : (
          favorites.map((fav: any) => (
            <div key={fav.id} className="flex items-center gap-3 p-3 bg-surface rounded-xl border border-line shadow-sm">
              <div className="flex-1 min-w-0">
                {fav.campaign ? (
                  <Link href={`/campana?id=${fav.campaign.id}`}>
                    <h3 className="font-semibold text-sm">{fav.campaign.title}</h3>
                    <p className="text-xs text-muted truncate">{fav.campaign.business?.name}</p>
                  </Link>
                ) : fav.business ? (
                  <Link href={`/local?slug=${fav.business.slug}`}>
                    <h3 className="font-semibold text-sm">{fav.business.name}</h3>
                    <p className="text-xs text-muted truncate">{fav.business.address}</p>
                  </Link>
                ) : null}
              </div>
              <button
                onClick={() => removeFav.mutate(fav.id)}
                disabled={removeFav.isPending && removeFav.variables === fav.id}
                aria-label={`Quitar ${fav.campaign?.title ?? fav.business?.name ?? 'favorito'} de favoritos`}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-faint hover:text-red-500 transition disabled:opacity-40"
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
