'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { MapPin, Crosshair, Loader2 } from 'lucide-react';
import type L from 'leaflet';
import { useUserLocation } from '@/lib/geolocation';

/**
 * Mapa para marcar dónde está el local. Lo usan "Crear negocio" y Ajustes.
 *
 * Toque en el mapa = pin. "Usar mi ubicación" = pin donde está el teléfono
 * (si todavía no tenía la ubicación, la pide y pone el pin cuando llega:
 * antes solo la pedía y el botón parecía no hacer nada). Cada pin busca la
 * dirección en Nominatim y se la pasa a `onChange`.
 */

// Centro de Catamarca
const DEFAULT_LAT = -28.4696;
const DEFAULT_LNG = -65.7852;

export interface Pin { lat: number; lng: number }

interface Props {
  initialPin?: Pin | null;
  /** Abrir el mapa de entrada (en Ajustes, si ya hay ubicación). */
  defaultOpen?: boolean;
  onChange: (pin: Pin, address: string) => void;
}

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

export function MapaUbicacion({ initialPin = null, defaultOpen = false, onChange }: Props) {
  const { location: userLocation, loading: locating, error: locError, requestLocation } = useUserLocation();
  const [pin, setPin] = useState<Pin | null>(initialPin);
  const [showMap, setShowMap] = useState(defaultOpen);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const leafletRef = useRef<typeof L | null>(null);
  const pinAlLlegarRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Si el dueño toca dos veces seguidas, la respuesta del primer toque puede
  // llegar después: solo vale la de la última consulta. Nominatim limita a 1
  // por segundo; un 4xx/5xx no se toma como dirección.
  const geocodeSeq = useRef(0);
  const reverseGeocode = useCallback(async (p: Pin) => {
    const seq = ++geocodeSeq.current;
    const fallback = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    let address = fallback;
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${p.lat}&lon=${p.lng}&format=json&addressdetails=1&accept-language=es`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data?.address) {
        const a = data.address;
        const parts: string[] = [];
        if (a.road) parts.push(a.road + (a.house_number ? ' ' + a.house_number : ''));
        if (a.suburb || a.neighbourhood) parts.push(a.suburb || a.neighbourhood);
        if (a.city || a.town || a.village) parts.push(a.city || a.town || a.village);
        address = parts.length > 0
          ? parts.join(', ')
          : (data.display_name ? String(data.display_name).split(',').slice(0, 3).join(', ') : fallback);
      }
    } catch { /* queda el fallback */ }
    if (seq === geocodeSeq.current) onChangeRef.current(p, address);
  }, []);

  const placePin = useCallback((lat: number, lng: number) => {
    const p = { lat, lng };
    setPin(p);
    void reverseGeocode(p);
    const map = mapInstanceRef.current;
    const leaflet = leafletRef.current;
    if (!map || !leaflet) return;
    if (markerRef.current) markerRef.current.setLatLng([lat, lng]);
    else markerRef.current = leaflet.marker([lat, lng], { icon: pinIconFor(leaflet) }).addTo(map);
  }, [reverseGeocode]);
  const placePinRef = useRef(placePin);
  placePinRef.current = placePin;

  // La ubicación llega cuando llega (o nunca). El mapa la lee de un ref para
  // no destruirse y recrearse cuando responde el GPS.
  const userLocationRef = useRef(userLocation);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  useEffect(() => {
    userLocationRef.current = userLocation;
    if (!userLocation) return;
    if (pinAlLlegarRef.current) {
      pinAlLlegarRef.current = false;
      mapInstanceRef.current?.setView([userLocation.lat, userLocation.lng], 16);
      placePinRef.current(userLocation.lat, userLocation.lng);
      return;
    }
    if (mapInstanceRef.current && !markerRef.current) {
      mapInstanceRef.current.setView([userLocation.lat, userLocation.lng], 15);
    }
  }, [userLocation]);

  // Leaflet, una sola vez por apertura.
  useEffect(() => {
    if (!showMap || !mapContainerRef.current || mapInstanceRef.current) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const initMap = async () => {
      const leaflet = await import('leaflet');
      if (cancelled || !mapContainerRef.current || mapInstanceRef.current) return;
      leafletRef.current = leaflet.default;

      const inicial = pinRef.current ?? userLocationRef.current;
      const map = leaflet.default.map(mapContainerRef.current, {
        center: [inicial?.lat ?? DEFAULT_LAT, inicial?.lng ?? DEFAULT_LNG],
        zoom: pinRef.current ? 17 : 15,
        zoomControl: true,
        attributionControl: false,
      });
      leaflet.default.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
      mapInstanceRef.current = map;

      if (pinRef.current) {
        markerRef.current = leaflet.default.marker([pinRef.current.lat, pinRef.current.lng], { icon: pinIconFor(leaflet.default) }).addTo(map);
      }
      map.on('click', (e: L.LeafletMouseEvent) => placePinRef.current(e.latlng.lat, e.latlng.lng));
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

  const useMyLocation = () => {
    if (!userLocation) {
      pinAlLlegarRef.current = true;
      void requestLocation();
      return;
    }
    mapInstanceRef.current?.setView([userLocation.lat, userLocation.lng], 16);
    placePin(userLocation.lat, userLocation.lng);
  };

  if (!showMap) {
    return (
      <button type="button" onClick={() => setShowMap(true)}
        className="w-full py-4 border-2 border-dashed border-line-strong rounded-xl text-center text-sm text-muted hover:border-brand-300 hover:text-brand-500 transition">
        <MapPin size={20} className="mx-auto mb-1" />
        {pin ? 'Tocá para ver o cambiar tu ubicación en el mapa' : 'Tocá para abrir el mapa y marcar tu ubicación'}
      </button>
    );
  }

  return (
    <div className="space-y-2">
      <div ref={mapContainerRef} className="w-full h-64 rounded-xl overflow-hidden border border-line-strong z-0" />
      <div className="flex items-center gap-2">
        <button type="button" onClick={useMyLocation} disabled={locating}
          className="flex items-center gap-1.5 min-h-[44px] text-xs font-medium text-brand-500 bg-brand-50 px-3 py-2 rounded-lg hover:bg-brand-100 transition disabled:opacity-60">
          {locating ? <Loader2 size={14} className="animate-spin" /> : <Crosshair size={14} />} Usar mi ubicación
        </button>
        <p className="text-xs text-faint italic">{pin ? '👆 Tocá otro punto para moverlo' : '👆 Tocá el mapa para marcar'}</p>
      </div>
      {locError && (
        <p role="alert" className="text-xs text-red-500">{locError} También podés tocar el mapa donde está tu local.</p>
      )}
    </div>
  );
}
