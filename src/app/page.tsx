'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { rubroDe } from '@/lib/rubro';
import { MapPin, Clock, Users, ChevronRight, Flame, Coffee, Dumbbell, Utensils, Music, Bike, Star, Sparkles } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Campaign, BusinessCategory } from '@/types/database';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { tap } from '@/lib/haptics';
import { SkeletonLista } from '@/components/shared/Skeleton';
import { PullToRefresh } from '@/components/shared/PullToRefresh';
import { DistanceBadge } from '@/components/shared/DistanceBadge';
import { UsarUbicacionBoton } from '@/components/shared/UsarUbicacion';
import { useUserLocation, haversineDistance } from '@/lib/geolocation';
import { StoriesBar } from '@/components/social/StoriesBar';
import { NovedadesFeed } from '@/components/social/NovedadesFeed';

const CATEGORY_ICONS: Record<string, typeof Coffee> = {
  cafeteria: Coffee,
  bar: Music,
  restaurante: Utensils,
  gimnasio: Dumbbell,
  cancha: Star,
  bicicleteria: Bike,
  cultural: Sparkles,
  experiencia: Flame,
};

const CAMPAIGN_TYPE_LABELS: Record<string, string> = {
  promo: '🏷️ Promo',
  group_promo: '👯 Grupal',
  event: '🎉 Evento',
  time_slot: '⏰ Franja',
};

function timeUntil(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = d.getTime() - now.getTime();
  if (diffMs < 0) return 'Ahora';
  const hours = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  if (hours < 1) return `En ${mins} min`;
  if (hours < 24) return `En ${hours}h`;
  return d.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric' });
}

export default function HomePage() {
  const { user, profile } = useAuth();
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const { location, loading: geoLoading, error: geoError, requestLocation } = useUserLocation();
  const queryClient = useQueryClient();

  // Clave propia: explorar pide las mismas categorías con otro orden y, con
  // la misma clave, una pantalla le pisaba el caché a la otra.
  const { data: categories } = useQuery({
    queryKey: ['business_categories', 'home'],
    queryFn: async () => {
      const data = await sb(supabase
        .from('business_categories')
        .select('*')
        .eq('is_active', true)
        .order('name'));
      return (data ?? []) as BusinessCategory[];
    },
  });

  const { data: campaigns, isLoading, error: queryError, refetch, isFetching } = useQuery({
    queryKey: ['campaigns_active', selectedCategory],
    queryFn: async () => {
      let query = supabase
        .from('campaigns')
        .select(`*, business:businesses(id, name, slug, logo_url, address, category_id, latitude, longitude)`)
        .eq('status', 'active')
        .gte('ends_at', new Date().toISOString())
        .order('is_featured', { ascending: false })
        .order('starts_at', { ascending: true });

      if (selectedCategory !== 'all' && categories) {
        const cat = categories.find(c => c.slug === selectedCategory);
        if (cat) {
          // Get business IDs for this category, then filter campaigns
          const bizData = await sb(supabase
            .from('businesses').select('id').eq('category_id', cat.id));
          const bizIds = bizData?.map(b => b.id) ?? [];
          if (bizIds.length === 0) return [];
          query = query.in('business_id', bizIds);
        }
      }

      // `if (error) return []` convertía cualquier fallo en "no hay promos".
      const data = await sb(query.limit(20));
      return (data ?? []) as (Campaign & { business: any })[];
    },
    enabled: selectedCategory === 'all' || (categories != null && categories.length > 0),
  });

  // Con ubicación, las promos se ordenan por cercanía (las sin coordenadas
  // van al final, en el orden de la base). Sin ubicación, queda el orden de
  // siempre: destacadas primero y después por fecha.
  const conDistancia = useMemo(() => {
    if (!campaigns) return campaigns;
    if (!location) return campaigns.map(c => ({ ...c, distance: undefined as number | undefined }));
    return campaigns
      .map(c => {
        const lat = c.business?.latitude, lng = c.business?.longitude;
        const distance = lat != null && lng != null
          ? haversineDistance(location.lat, location.lng, Number(lat), Number(lng))
          : undefined;
        return { ...c, distance };
      })
      .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
  }, [campaigns, location]);

  return (
    // Tirar para refrescar también trae historias y novedades nuevas: si no,
    // el gesto parecía no hacer nada arriba de todo, que es donde se hace.
    <PullToRefresh onRefresh={() => Promise.all([
      refetch(),
      queryClient.invalidateQueries({ queryKey: ['stories_bar'] }),
      queryClient.invalidateQueries({ queryKey: ['posts_feed'] }),
    ])}>
    <div className="max-w-lg mx-auto">
      {/* Header */}
      <header className="px-4 pt-6 pb-3 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-display font-bold text-gradient">Pintó 🔥</h1>
          <p className="text-sm text-muted mt-0.5">¿Qué hacemos hoy en Catamarca? 🤔</p>
        </div>
        {user ? (
          <Link href="/perfil" aria-label="Mi perfil" className="w-11 h-11 rounded-full bg-brand-100 flex items-center justify-center text-brand-600 font-semibold text-sm">
            {profile?.full_name?.[0]?.toUpperCase() ?? '🙂'}
          </Link>
        ) : (
          <Link href="/login" className="text-sm font-medium text-brand-500 border border-brand-200 rounded-full px-4 py-1.5 hover:bg-brand-50 transition">
            🚪 Entrar
          </Link>
        )}
      </header>

      {/* Historias de los negocios: lo primero que se mira, como en Instagram. */}
      <StoriesBar />

      {/*
        Accesos directos.

        Explorar, Cerca y Comunidad eran pestañas de la barra inferior. Se
        sacaron de ahí —cinco de seis pestañas eran "contenido" y nadie
        entendía la diferencia— pero tenían que seguir a un toque de
        distancia. Acá arriba, además, se leen como lo que son: formas de
        mirar lo mismo, no destinos separados.
      */}
      <div className="grid grid-cols-4 gap-2 px-4 pb-4">
        {[
          { href: '/explorar', emoji: '🔍', label: 'Explorar' },
          { href: '/cerca',    emoji: '📍', label: 'Cerca' },
          { href: '/planes/mis-planes', emoji: '🤝', label: 'Mis planes' },
          { href: '/feed',     emoji: '📣', label: 'Comunidad' },
        ].map(a => (
          <Link
            key={a.href}
            href={a.href}
            onClick={() => void tap()}
            className="flex flex-col items-center justify-center gap-1 min-h-[64px] py-2 bg-surface border border-line rounded-2xl active:scale-95 transition"
          >
            <span className="text-lg leading-none">{a.emoji}</span>
            <span className="text-[0.65rem] font-medium text-muted">{a.label}</span>
          </Link>
        ))}
      </div>

      {/* Categories */}
      <div className="flex gap-2 px-4 pb-3 overflow-x-auto no-scrollbar">
        <button
          onClick={() => setSelectedCategory('all')}
          className={`shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-full text-sm font-medium transition-all
            ${selectedCategory === 'all'
              ? 'bg-brand-500 text-white shadow-md shadow-brand-500/25'
              : 'bg-surface text-muted border border-line-strong hover:border-line-strong'}`}
        >
          <Flame size={14} /> Todos
        </button>
        {categories?.map(cat => {
          // Los rubros nuevos (035) no tienen ícono propio: va el de su tipo.
          const Icon = CATEGORY_ICONS[cat.slug] ?? rubroDe(cat.kind ?? null).Icono;
          return (
            <button
              key={cat.id}
              onClick={() => setSelectedCategory(cat.slug)}
              className={`shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-full text-sm font-medium transition-all
                ${selectedCategory === cat.slug
                  ? 'bg-brand-500 text-white shadow-md shadow-brand-500/25'
                  : 'bg-surface text-muted border border-line-strong hover:border-line-strong'}`}
            >
              <Icon size={14} /> {cat.name}
            </button>
          );
        })}
      </div>

      {/* Ubicación: se pide sólo con un toque (o sola si ya hay permiso). */}
      {!location && (
        <div className="px-4 pb-3 flex items-center gap-3">
          <UsarUbicacionBoton onClick={() => void requestLocation()} loading={geoLoading} className="shrink-0" />
          <p className="text-xs text-faint">{geoError ?? 'Para ver primero lo que tenés más cerca.'}</p>
        </div>
      )}

      {/* Campaign Cards */}
      <div className="px-4 space-y-3 pb-6">
        {isLoading ? (
          <PageSpinner fullScreen={false} onRetry={() => void refetch()} skeleton={<SkeletonLista cuantos={4} />} />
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
        ) : !conDistancia?.length ? (
          <div className="text-center py-16">
            <p className="text-5xl mb-3">😴</p>
            <p className="text-muted font-medium">No hay promos ahora</p>
            <p className="text-sm text-faint mt-1">¡Volvé más tarde o cambiá el filtro! 🔍</p>
          </div>
        ) : (
          conDistancia.map(campaign => (
            <Link
              key={campaign.id}
              href={`/campana?id=${campaign.id}`}
              className="block bg-surface rounded-2xl border border-line shadow-sm hover:shadow-md transition-shadow overflow-hidden"
            >
              {campaign.banner_image_url && (
                <div className="h-32 bg-subtle overflow-hidden">
                  <img src={campaign.banner_image_url} alt="" className="w-full h-full object-cover" />
                </div>
              )}
              <div className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-brand-50 text-brand-600">
                        {CAMPAIGN_TYPE_LABELS[campaign.type] ?? campaign.type}
                      </span>
                      {campaign.is_featured && (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-yellow-50 text-yellow-600 dark:bg-yellow-500/15 dark:text-yellow-300">⭐ Destacado</span>
                      )}
                      {campaign.is_free && (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300">Gratis</span>
                      )}
                    </div>
                    <h3 className="font-semibold text-ink leading-snug">{campaign.title}</h3>
                    <p className="text-sm text-muted mt-0.5 line-clamp-2">{campaign.short_description}</p>
                  </div>
                  {campaign.distance != null && <DistanceBadge distance={campaign.distance} />}
                  <ChevronRight size={18} className="text-faint mt-1 shrink-0" />
                </div>

                <div className="flex items-center gap-3 mt-3 text-xs text-faint">
                  {campaign.business && (
                    <span className="flex items-center gap-1">
                      <span className="w-5 h-5 rounded-full bg-subtle flex items-center justify-center text-[0.6rem] font-bold text-muted">
                        {campaign.business.name?.[0]}
                      </span>
                      <span className="font-medium text-muted">{campaign.business.name}</span>
                    </span>
                  )}
                  <span className="flex items-center gap-0.5">
                    <Clock size={12} />
                    <span className="text-brand-500 font-medium">{timeUntil(campaign.starts_at)}</span>
                  </span>
                  {campaign.max_capacity && (
                    <span className="flex items-center gap-0.5">
                      <Users size={12} />
                      {campaign.max_capacity} lugares
                    </span>
                  )}
                </div>
              </div>
            </Link>
          ))
        )}
      </div>

      <NovedadesFeed />
    </div>
    </PullToRefresh>
  );
}
