'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, MapPin, Crosshair, X, Loader2 } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUserLocation } from '@/lib/geolocation';
import type L from 'leaflet';
import { sb } from '@/lib/sb';
import { useMyBusiness, MY_BUSINESS_KEY } from '@/lib/business';
import { moderateAll } from '@/lib/moderation';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { exito, error as hapticError } from '@/lib/haptics';

// Catamarca center
const DEFAULT_LAT = -28.4696;
const DEFAULT_LNG = -65.7852;

export default function NuevoNegocioPage() {
  const router = useRouter();
  const { user, refreshProfile } = useAuth();
  const { location: userLocation, loading: locating, requestLocation } = useUserLocation();
  const { business: existing, isLoading: loadingExisting } = useMyBusiness();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    name: '', description: '', phone: '', whatsapp: '', instagram: '',
    category_id: '',
  });

  // Map state
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const [address, setAddress] = useState('');
  const [showMap, setShowMap] = useState(false);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const leafletRef = useRef<typeof L | null>(null);

  const { data: categories } = useQuery({
    queryKey: ['business_categories'],
    queryFn: async () => {
      const data = await sb(supabase.from('business_categories').select('*').eq('is_active', true).order('sort_order'));
      return data ?? [];
    },
  });

  // Reverse geocode
  //
  // Cada toque en el mapa dispara una consulta a Nominatim. Si el dueño
  // tocaba dos veces seguidas, la respuesta del primer toque podía llegar
  // después y pisar la dirección del segundo. Ahora solo se acepta la
  // respuesta de la última consulta. Y una respuesta 4xx/5xx (Nominatim
  // limita a 1 por segundo) ya no se toma como dirección válida.
  const geocodeSeq = useRef(0);
  const reverseGeocode = useCallback(async (lat: number, lng: number) => {
    const seq = ++geocodeSeq.current;
    const fallback = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&addressdetails=1&accept-language=es`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== geocodeSeq.current) return;
      if (data?.address) {
        const a = data.address;
        const parts = [];
        if (a.road) parts.push(a.road + (a.house_number ? ' ' + a.house_number : ''));
        if (a.suburb || a.neighbourhood) parts.push(a.suburb || a.neighbourhood);
        if (a.city || a.town || a.village) parts.push(a.city || a.town || a.village);
        setAddress(parts.length > 0
          ? parts.join(', ')
          : (data.display_name ? String(data.display_name).split(',').slice(0, 3).join(', ') : fallback));
      } else {
        setAddress(fallback);
      }
    } catch {
      if (seq === geocodeSeq.current) setAddress(fallback);
    }
  }, []);

  const pinIconFor = (leaflet: typeof L) => leaflet.divIcon({
    className: 'custom-pin',
    html: `<div style="
      width: 32px; height: 32px;
      background: #6C5CE7;
      border-radius: 50% 50% 50% 0;
      transform: rotate(-45deg);
      border: 3px solid white;
      box-shadow: 0 2px 8px rgba(0,0,0,0.3);
      display: flex; align-items: center; justify-content: center;
    "><div style="transform: rotate(45deg); color: white; font-size: 14px;">📍</div></div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 32],
  });

  // Coloca (o mueve) el pin. Lo usan el toque en el mapa y "Usar mi ubicación".
  const placePin = useCallback((lat: number, lng: number) => {
    setPin({ lat, lng });
    void reverseGeocode(lat, lng);
    const map = mapInstanceRef.current;
    const leaflet = leafletRef.current;
    if (!map || !leaflet) return;
    if (markerRef.current) markerRef.current.setLatLng([lat, lng]);
    else markerRef.current = leaflet.marker([lat, lng], { icon: pinIconFor(leaflet) }).addTo(map);
  }, [reverseGeocode]);

  // La ubicación llega cuando llega (o nunca). El mapa la lee de un ref
  // para no depender de ella: antes el efecto tenía `userLocation` en las
  // dependencias y, cuando el GPS respondía, el mapa se destruía y se
  // volvía a crear — se perdía el pin y Leaflet tiraba "Map container is
  // already initialized".
  const userLocationRef = useRef(userLocation);
  useEffect(() => {
    userLocationRef.current = userLocation;
    // Si el mapa ya está abierto y todavía no hay pin, se centra ahí.
    if (userLocation && mapInstanceRef.current && !markerRef.current) {
      mapInstanceRef.current.setView([userLocation.lat, userLocation.lng], 15);
    }
  }, [userLocation]);

  const placePinRef = useRef(placePin);
  placePinRef.current = placePin;

  // Initialize Leaflet map (una sola vez por apertura)
  useEffect(() => {
    if (!showMap || !mapContainerRef.current || mapInstanceRef.current) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const initMap = async () => {
      const leaflet = await import('leaflet');
      // El import es asíncrono: si en el medio se desmontó la pantalla (o
      // React corrió el efecto dos veces), no hay que crear nada.
      if (cancelled || !mapContainerRef.current || mapInstanceRef.current) return;
      leafletRef.current = leaflet.default;

      // El CSS de Leaflet ya viene empaquetado desde globals.css
      // (@import "leaflet/dist/leaflet.css"). Antes se inyectaba además un
      // <link> a unpkg.com: sin internet el mapa quedaba sin estilos y era
      // una dependencia de CDN dentro de un APK.

      const loc = userLocationRef.current;
      const map = leaflet.default.map(mapContainerRef.current, {
        center: [loc?.lat ?? DEFAULT_LAT, loc?.lng ?? DEFAULT_LNG],
        zoom: 15,
        zoomControl: true,
        attributionControl: false,
      });

      leaflet.default.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
      }).addTo(map);

      mapInstanceRef.current = map;

      // Click to place pin
      map.on('click', (e: L.LeafletMouseEvent) => placePinRef.current(e.latlng.lat, e.latlng.lng));

      // Fix leaflet size issue
      timer = setTimeout(() => mapInstanceRef.current?.invalidateSize(), 300);
    };

    void initMap();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        markerRef.current = null;
      }
    };
  }, [showMap]);

  // Center on user location
  const useMyLocation = useCallback(() => {
    if (!userLocation) {
      void requestLocation();
      return;
    }
    mapInstanceRef.current?.setView([userLocation.lat, userLocation.lng], 16);
    placePin(userLocation.lat, userLocation.lng);
  }, [userLocation, placePin, requestLocation]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (loading) return;
    if (!form.name.trim()) { setError('El nombre es obligatorio'); return; }
    if (!form.category_id) { setError('Seleccioná una categoría'); return; }
    if (!user) { router.push('/login'); return; }
    // El nombre y la descripción son lo primero que ve la gente en el
    // mapa y en la ficha: pasaban sin ningún filtro.
    const mod = moderateAll(form.name, form.description, form.instagram);
    if (!mod.ok) { setError(mod.reason); void hapticError(); return; }

    setLoading(true);
    setError('');

    const slug = form.name.trim().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
      + '-' + Date.now().toString(36);

    const payload = {
      owner_user_id: user.id,
      name: form.name.trim(),
      slug,
      description: form.description.trim() || null,
      address: address || null,
      phone: form.phone.trim() || null,
      whatsapp: form.whatsapp.trim() || null,
      instagram: form.instagram.trim() || null,
      category_id: form.category_id,
      city_id: 'c1000000-0000-0000-0000-000000000001',
      zone_id: null,
      latitude: pin?.lat ?? null,
      longitude: pin?.lng ?? null,
      // status ya NO se manda desde el cliente: lo fija el trigger de la
      // base (force_business_unverified, 020).
    };

    try {
      const { error: insertError, data } = await supabase
        .from('businesses')
        .insert(payload)
        .select();

      if (insertError) {
        throw new Error(insertError.message || 'Error en la base de datos');
      }

      // 2. Update user role to business
      const { error: profileError } = await supabase
        .from('profiles')
        .update({ role: 'business' })
        .eq('id', user.id);

      if (profileError) console.warn('[Pinto] Failed to update profile role:', profileError);

      // 3. Refresh profile and invalidate queries
      //
      // Antes se invalidaba ['my_business'], una clave que el panel no
      // usaba: el panel seguía diciendo "Creá tu negocio" y el dueño lo
      // creaba de nuevo. Ahora hay una sola clave (src/lib/business.ts).
      void exito();
      await refreshProfile();
      await queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });

      router.push('/negocio?nuevo=1');
    } catch (err: any) {
      console.error('[Pinto] Create business error:', err);
      void hapticError();
      setError(err?.message || 'Error al crear el negocio');
      setLoading(false);
    }
  };

  if (loadingExisting) return <PageSpinner />;

  // Ya tiene uno: crear otro era justamente como aparecían los duplicados.
  // La base ahora también lo impide (023), pero mejor no llegar al error.
  if (existing) {
    return (
      <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <p className="text-5xl mb-3">🏪</p>
        <p className="font-medium text-ink mb-1">Ya tenés un negocio: {existing.name}</p>
        <p className="text-sm text-muted mb-6">Cada cuenta puede tener un solo negocio.</p>
        <button onClick={() => router.replace('/negocio')}
          className="px-6 min-h-[44px] bg-accent-500 text-white rounded-xl font-medium shadow-md">Ir a mi negocio</button>
      </div>
    );
  }

  const inputClass = "w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-accent-400 focus:ring-2 focus:ring-accent-100 outline-none transition text-sm";

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => router.back()} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <h1 className="text-lg font-display font-bold">Crear mi negocio</h1>
      </header>

      <form onSubmit={handleSubmit} className="px-4 space-y-4">
        {error && (
          <div className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100 flex items-center justify-between">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} aria-label="Cerrar error" className="-m-2 min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"><X size={14} /></button>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Nombre del negocio *</label>
          <input type="text" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inputClass} placeholder="Ej: Café Central" maxLength={80} />
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Categoría *</label>
          <select value={form.category_id} onChange={e => setForm({ ...form, category_id: e.target.value })} className={inputClass}>
            <option value="">Seleccioná una categoría</option>
            {categories?.map((c: any) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción</label>
          <textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className={inputClass} rows={3} placeholder="Contanos sobre tu negocio" />
        </div>

        {/* MAP */}
        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">
            <MapPin size={14} className="inline mr-1" /> Ubicación
          </label>

          {!showMap ? (
            <button type="button" onClick={() => setShowMap(true)}
              className="w-full py-4 border-2 border-dashed border-line-strong rounded-xl text-center text-sm text-muted hover:border-brand-300 hover:text-brand-500 transition">
              <MapPin size={20} className="mx-auto mb-1" />
              Tocá para abrir el mapa y marcar tu ubicación
            </button>
          ) : (
            <div className="space-y-2">
              <div ref={mapContainerRef} className="w-full h-64 rounded-xl overflow-hidden border border-line-strong z-0" />

              <div className="flex items-center gap-2">
                <button type="button" onClick={useMyLocation} disabled={locating}
                  className="flex items-center gap-1.5 min-h-[44px] text-xs font-medium text-brand-500 bg-brand-50 px-3 py-2 rounded-lg hover:bg-brand-100 transition disabled:opacity-60">
                  {locating ? <Loader2 size={14} className="animate-spin" /> : <Crosshair size={14} />} Usar mi ubicación
                </button>

                {!pin && <p className="text-xs text-faint italic">👆 Tocá el mapa para marcar</p>}
              </div>

              {address && (
                <div className="bg-green-50 border border-green-100 rounded-xl px-3 py-2">
                  <p className="text-xs text-green-700 font-medium flex items-center gap-1">
                    <MapPin size={12} /> {address}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Teléfono</label>
            <input type="tel" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} className={inputClass} placeholder="3834-000000" />
          </div>
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">WhatsApp</label>
            <input type="tel" value={form.whatsapp} onChange={e => setForm({ ...form, whatsapp: e.target.value })} className={inputClass} placeholder="3834-000000" />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Instagram</label>
          <input type="text" value={form.instagram} onChange={e => setForm({ ...form, instagram: e.target.value })} className={inputClass} placeholder="@tunegocio" />
        </div>

        <button type="submit" disabled={loading}
          className="w-full py-3.5 bg-accent-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md shadow-accent-500/20 transition hover:bg-accent-600">
          {loading ? (
            <span className="flex items-center justify-center gap-2">
              <Loader2 size={16} className="animate-spin" /> Creando...
            </span>
          ) : 'Crear negocio 🚀'}
        </button>
      </form>
    </div>
  );
}
