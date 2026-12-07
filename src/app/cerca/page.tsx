'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MapPin, Navigation, Users, ChevronRight, RefreshCw, Map, List } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useQuery } from '@tanstack/react-query';
import { useUserLocation, haversineDistance } from '@/lib/geolocation';
import { DistanceBadge } from '@/components/shared/DistanceBadge';
import { QueryState } from '@/components/shared/QueryState';
import { UsarUbicacionBoton } from '@/components/shared/UsarUbicacion';
import { hrefDeApp } from '@/components/shared/basePath';
import { today } from '@/lib/dates';
import { sb } from '@/lib/sb';

/**
 * Caja de coordenadas alrededor del usuario.
 *
 * Antes se traían 50 filas cualquiera (sin orden) y la distancia se filtraba
 * en el cliente: si las 50 primeras eran de la otra punta de la ciudad, la
 * pantalla decía "No hay promos cerca" aunque hubiera una a la vuelta. Ahora
 * el recorte grueso lo hace la base con un rectángulo y el cliente sólo
 * descarta las esquinas (el círculo exacto) y ordena por distancia.
 */
function cajaAlrededor(lat: number, lng: number, km: number) {
  const dLat = km / 111.32;
  const dLng = km / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLng: lng - dLng, maxLng: lng + dLng };
}

const TOPE_FILAS = 100;

/** Agrega la distancia al usuario, descarta lo que queda fuera del radio y ordena. */
function cercanos<T extends { latitude: number; longitude: number }>(
  items: T[], lat: number, lng: number, km: number,
): (T & { distance: number })[] {
  return items
    .filter((i) => Number.isFinite(i.latitude) && Number.isFinite(i.longitude))
    .map((i) => ({ ...i, distance: haversineDistance(lat, lng, i.latitude, i.longitude) }))
    .filter((i) => i.distance <= km)
    .sort((a, b) => a.distance - b.distance);
}

export default function CercaPage() {
  const router = useRouter();
  const { location, loading: geoLoading, error: geoError, requestLocation } = useUserLocation();
  const [tab, setTab] = useState<'campaigns' | 'businesses' | 'plans'>('campaigns');
  const [maxKm, setMaxKm] = useState(10);
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const mapRef = useRef<HTMLDivElement>(null);
  // El mapa vive en estado y no en un ref: el efecto de los marcadores tiene
  // que volver a correr cuando el mapa termina de crearse. Con un ref, ese
  // efecto corría antes de que el import() de Leaflet resolviera, encontraba
  // el ref vacío y no volvía a correr nunca: el mapa salía sin marcadores.
  const [map, setMap] = useState<any>(null);
  const markerIconRef = useRef<any>(null);


  const caja = location ? cajaAlrededor(location.lat, location.lng, maxKm) : null;

  const campaignsQ = useQuery({
    queryKey: ['nearby_campaigns', location?.lat, location?.lng, maxKm],
    queryFn: async () => {
      if (!location || !caja) return [];
      // !inner: sin eso el filtro sobre business.* sólo vacía el embebido y
      // la campaña vuelve igual, con business = null.
      const data = await sb(supabase.from('campaigns')
        .select('*, business:businesses!inner(id, name, slug, address, latitude, longitude, category:business_categories(name, icon, kind, slug, catalog_label, booking_label))')
        .eq('status', 'active').gte('ends_at', new Date().toISOString())
        .gte('business.latitude', caja.minLat).lte('business.latitude', caja.maxLat)
        .gte('business.longitude', caja.minLng).lte('business.longitude', caja.maxLng)
        .order('ends_at', { ascending: true })
        .limit(TOPE_FILAS));
      const withBizCoords = (data ?? []).filter((c: any) => c.business?.latitude != null && c.business?.longitude != null);
      return cercanos(
        withBizCoords.map((c: any) => ({ ...c, latitude: Number(c.business.latitude), longitude: Number(c.business.longitude) })),
        location.lat, location.lng, maxKm,
      );
    },
    enabled: !!location && tab === 'campaigns',
  });

  const businessesQ = useQuery({
    queryKey: ['nearby_businesses', location?.lat, location?.lng, maxKm],
    queryFn: async () => {
      if (!location || !caja) return [];
      const data = await sb(supabase.from('businesses').select('*, category:business_categories(name, icon, kind, slug, catalog_label, booking_label)')
        .eq('status', 'active')
        .gte('latitude', caja.minLat).lte('latitude', caja.maxLat)
        .gte('longitude', caja.minLng).lte('longitude', caja.maxLng)
        .order('name')
        .limit(TOPE_FILAS));
      const conNumeros = (data ?? []).map((b: any) => ({ ...b, latitude: Number(b.latitude), longitude: Number(b.longitude) }));
      return cercanos(conNumeros, location.lat, location.lng, maxKm);
    },
    enabled: !!location && tab === 'businesses',
  });

  const plansQ = useQuery({
    queryKey: ['nearby_plans', location?.lat, location?.lng, maxKm],
    queryFn: async () => {
      if (!location || !caja) return [];
      const data = await sb(supabase.from('social_plans')
        .select('*, creator:profiles!creator_id(full_name)')
        .eq('status', 'open').eq('visibility', 'public')
        .gte('plan_date', today())
        .gte('latitude', caja.minLat).lte('latitude', caja.maxLat)
        .gte('longitude', caja.minLng).lte('longitude', caja.maxLng)
        .order('plan_date', { ascending: true })
        .limit(TOPE_FILAS));
      const conNumeros = (data ?? []).map((p: any) => ({ ...p, latitude: Number(p.latitude), longitude: Number(p.longitude) }));
      return cercanos(conNumeros, location.lat, location.lng, maxKm);
    },
    enabled: !!location && tab === 'plans',
  });

  const nearbyCampaigns = campaignsQ.data;
  const nearbyBusinesses = businessesQ.data;
  const nearbyPlans = plansQ.data;
  const activeQ = tab === 'campaigns' ? campaignsQ : tab === 'businesses' ? businessesQ : plansQ;

  // Inicialización del mapa
  useEffect(() => {
    if (viewMode !== 'map' || !location || !mapRef.current) return;
    const node = mapRef.current;
    let cancelado = false;
    let instancia: any = null;

    import('leaflet').then((L) => {
      // Si mientras se bajaba Leaflet el usuario volvió a la lista o se fue
      // de la pantalla, el nodo ya no está: crear el mapa ahí tiraba
      // "Map container not found" o dejaba un mapa huérfano.
      if (cancelado || !node.isConnected) return;

      // Leaflet resuelve el icono del marcador a partir de la URL del PNG
      // que encuentra en su CSS y deriva marker-icon-2x.png y
      // marker-shadow.png por sustitución de texto. El bundler solo emite
      // marker-icon.png, así que en cualquier pantalla retina (o sea:
      // todos los celulares) las dos derivadas daban 404 y los marcadores
      // salían invisibles. Se fuerza un divIcon propio y no se depende
      // de las imágenes de Leaflet.
      markerIconRef.current = L.divIcon({
        className: 'pinto-map-pin',
        html: '<div style="width:26px;height:26px;background:#FF6B4A;border:3px solid #fff;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 2px 6px rgba(0,0,0,.35)"></div>',
        iconSize: [26, 26],
        iconAnchor: [13, 26],
        popupAnchor: [0, -24],
      });

      instancia = L.map(node).setView([location.lat, location.lng], 14);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap'
      }).addTo(instancia);

      // Marcador de la ubicación del usuario
      L.circleMarker([location.lat, location.lng], {
        radius: 8,
        fillColor: '#3B82F6',
        fillOpacity: 1,
        color: 'white',
        weight: 3
      }).addTo(instancia).bindPopup('Tu ubicación');

      setMap(instancia);
    });

    return () => {
      cancelado = true;
      if (instancia) instancia.remove();
      setMap(null);
    };
  }, [viewMode, location]);

  // Marcadores: corre cuando el mapa existe y cada vez que cambian los datos.
  useEffect(() => {
    if (!map) return;
    let cancelado = false;
    const capa: any[] = [];

    import('leaflet').then((L) => {
      if (cancelado) return;
      const items = tab === 'campaigns' ? nearbyCampaigns : tab === 'businesses' ? nearbyBusinesses : nearbyPlans;
      items?.forEach((item: any) => {
        if (item.latitude == null || item.longitude == null) return;
        const marker = L.marker(
          [item.latitude, item.longitude],
          markerIconRef.current ? { icon: markerIconRef.current } : undefined,
        ).addTo(map);
        capa.push(marker);

        // El popup se arma con nodos del DOM y textContent en vez de con
        // una plantilla de HTML. item.title / item.name son texto escrito
        // por usuarios: interpolarlos crudos permitía inyectar
        // <img src=x onerror=...> y ejecutar JS con acceso a la sesión.
        const ruta =
          tab === 'campaigns' ? `/campana?id=${encodeURIComponent(item.id)}`
          : tab === 'businesses' ? `/local?slug=${encodeURIComponent(item.slug ?? '')}`
          : `/planes/detalle?id=${encodeURIComponent(item.id)}`;

        const box = document.createElement('div');
        box.style.cssText = 'font-family:inherit;font-size:13px';

        const title = document.createElement('p');
        title.style.cssText = 'font-weight:700;margin-bottom:2px';
        title.textContent = item.title || item.name || '';

        const sub = document.createElement('p');
        sub.style.cssText = 'color:#6B7280;margin-bottom:4px';
        sub.textContent = item.business?.name || item.address || '';

        // El href lleva el basePath (GitHub Pages sirve bajo /Pinto/) para
        // que "abrir en pestaña nueva" funcione; el toque normal pasa por el
        // router y no recarga la app.
        const link = document.createElement('a');
        link.href = hrefDeApp(ruta);
        link.style.cssText = 'color:#FF6B4A;font-weight:600;text-decoration:none;display:inline-block;padding:6px 0';
        link.textContent = 'Ver más →';
        link.addEventListener('click', (e) => {
          e.preventDefault();
          router.push(ruta);
        });

        box.append(title, sub, link);
        marker.bindPopup(box);
      });
    });

    return () => {
      cancelado = true;
      capa.forEach((m) => m.remove());
    };
  }, [map, tab, nearbyCampaigns, nearbyBusinesses, nearbyPlans, router]);

  if (geoLoading) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <Navigation size={40} className="text-brand-300 mb-4 animate-pulse" />
      <p className="text-muted">Obteniendo tu ubicación...</p>
    </div>
  );

  if (!location) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <MapPin size={48} className="text-gray-200 mb-4" />
      <p className="text-muted mb-4">{geoError || 'Usamos tu ubicación sólo para mostrarte lo que hay cerca. No se guarda.'}</p>
      {geoError ? (
        <button onClick={() => void requestLocation()} className="min-h-[44px] text-brand-500 font-medium flex items-center gap-1">
          <RefreshCw size={14} /> Intentar de nuevo
        </button>
      ) : (
        <UsarUbicacionBoton onClick={() => void requestLocation()} />
      )}
    </div>
  );

  return (
    // Alto = pantalla menos la barra de abajo y los recortes del notch: con
    // h-screen la parte de abajo del mapa quedaba tapada por el BottomNav.
    <div
      className="max-w-lg mx-auto pb-3 flex flex-col"
      style={{ height: 'calc(100dvh - 4rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))' }}
    >
      <header className="px-4 pt-6 pb-3 flex items-center justify-between shrink-0">
        <div>
          <h1 className="text-xl font-display font-bold flex items-center gap-2">
            <Navigation size={20} className="text-brand-500" /> Cerca mío
          </h1>
          <p className="text-sm text-muted">Descubrí qué hay cerca tuyo</p>
        </div>
        <button onClick={() => setViewMode(v => v === 'list' ? 'map' : 'list')}
          aria-label={viewMode === 'list' ? 'Ver en el mapa' : 'Ver como lista'}
          className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-subtle rounded-xl text-muted">
          {viewMode === 'list' ? <Map size={18} /> : <List size={18} />}
        </button>
      </header>

      {/* Distance filter */}
      <div className="px-4 pb-3 flex items-center gap-2 shrink-0">
        <span className="text-xs text-muted">Radio:</span>
        {[2, 5, 10, 25].map(km => (
          <button key={km} onClick={() => setMaxKm(km)} aria-pressed={maxKm === km}
            className={`text-xs px-3 py-2.5 min-h-[36px] rounded-full font-medium transition ${maxKm === km ? 'bg-brand-500 text-white' : 'bg-subtle text-muted'}`}>
            {km} km
          </button>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-4 pb-3 shrink-0">
        {[
          { key: 'campaigns', label: '📢 Promos', count: nearbyCampaigns?.length },
          { key: 'businesses', label: '🏪 Negocios', count: nearbyBusinesses?.length },
          { key: 'plans', label: '👥 Planes', count: nearbyPlans?.length },
        ].map(t => (
          <button key={t.key} onClick={() => setTab(t.key as any)}
            className={`px-3 py-2 rounded-full text-sm font-medium transition ${tab === t.key ? 'bg-gray-900 text-white' : 'bg-subtle text-muted'}`}>
            {t.label} {t.count !== undefined ? `(${t.count})` : ''}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto px-4 space-y-3 relative">
        {viewMode === 'map' ? (
          <div ref={mapRef} className="absolute inset-0 z-0 bg-subtle" />
        ) : (
          <QueryState
            isLoading={activeQ.isLoading}
            error={activeQ.error}
            onRetry={() => void activeQ.refetch()}
            isRetrying={activeQ.isFetching}
          >
          <div className="space-y-3 py-1">
            {tab === 'campaigns' && (
              !nearbyCampaigns?.length ? (
                <p className="text-center py-10 text-faint text-sm">No hay promos cerca a {maxKm} km</p>
              ) : nearbyCampaigns.map((c: any) => (
                <Link key={c.id} href={`/campana?id=${c.id}`} className="flex items-center gap-3 p-3 bg-surface rounded-xl border border-line shadow-sm">
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-sm truncate">{c.title}</h3>
                    <p className="text-xs text-muted">{c.business?.name}</p>
                  </div>
                  <DistanceBadge distance={c.distance} />
                  <ChevronRight size={14} className="text-faint" />
                </Link>
              ))
            )}

            {tab === 'businesses' && (
              !nearbyBusinesses?.length ? (
                <p className="text-center py-10 text-faint text-sm">No hay negocios cerca a {maxKm} km</p>
              ) : nearbyBusinesses.map((b: any) => (
                <Link key={b.id} href={`/local?slug=${b.slug}`} className="flex items-center gap-3 p-3 bg-surface rounded-xl border border-line shadow-sm">
                  <div className="w-10 h-10 rounded-xl bg-subtle flex items-center justify-center text-lg">{b.category?.icon || '🏪'}</div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-sm truncate">{b.name}</h3>
                    <p className="text-xs text-muted truncate">{b.address}</p>
                  </div>
                  <DistanceBadge distance={b.distance} />
                  <ChevronRight size={14} className="text-faint" />
                </Link>
              ))
            )}

            {tab === 'plans' && (
              !nearbyPlans?.length ? (
                <p className="text-center py-10 text-faint text-sm">No hay planes cerca a {maxKm} km</p>
              ) : nearbyPlans.map((p: any) => (
                <Link key={p.id} href={`/planes/detalle?id=${p.id}`} className="flex items-center gap-3 p-3 bg-surface rounded-xl border border-line shadow-sm">
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-sm truncate">{p.title}</h3>
                    <div className="flex items-center gap-2 text-xs text-faint mt-0.5">
                      <span>{p.creator?.full_name}</span>
                      <span><Users size={10} className="inline" /> {p.members_count ?? 0}/{p.max_members}</span>
                    </div>
                  </div>
                  <DistanceBadge distance={p.distance} />
                  <ChevronRight size={14} className="text-faint" />
                </Link>
              ))
            )}
          </div>
          </QueryState>
        )}
      </div>
    </div>
  );
}
