'use client';

import { useState, useEffect, useCallback } from 'react';

interface UserLocation {
  lat: number;
  lng: number;
}

interface UseLocationReturn {
  location: UserLocation | null;
  loading: boolean;
  error: string | null;
  /** Pide la ubicación. Llamarla desde un toque: el navegador muestra su propio cartel. */
  requestLocation: () => Promise<void>;
}

const CACHE_KEY = 'pinto:lastLocation';
const CACHE_MAX_AGE_MS = 10 * 60_000;

function leerCache(): UserLocation | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as UserLocation & { at: number };
    return Date.now() - v.at < CACHE_MAX_AGE_MS ? { lat: v.lat, lng: v.lng } : null;
  } catch {
    return null;
  }
}

function guardarCache(l: UserLocation) {
  try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ...l, at: Date.now() })); } catch { /* storage bloqueado */ }
}

function mensaje(err: GeolocationPositionError | Error): string {
  if ('code' in err) {
    if (err.code === 1) return 'Sin permiso de ubicación. Activalo desde el candado de la barra de direcciones o los ajustes de la app.';
    if (err.code === 3) return 'Tardó demasiado en encontrar tu ubicación. Probá de nuevo.';
    return 'No pudimos obtener tu ubicación.';
  }
  return err.message || 'No pudimos obtener tu ubicación.';
}

/**
 * Ubicación del usuario con la API del navegador.
 *
 * Antes usaba @capacitor/geolocation, cuya versión web tira "Not implemented
 * on web." en requestPermissions(): en la PWA la ubicación no andaba nunca.
 *
 * No pide permiso al montar: un cartel de permiso sin contexto se rechaza
 * casi siempre, y una vez rechazado no se puede volver a pedir. Solo se
 * resuelve sola si el permiso YA estaba concedido; si no, la pantalla muestra
 * "Usar mi ubicación" y llama a requestLocation() desde el toque.
 */
export function useUserLocation(): UseLocationReturn {
  const [location, setLocation] = useState<UserLocation | null>(() =>
    typeof window === 'undefined' ? null : leerCache());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestLocation = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError('Este navegador no permite obtener la ubicación.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        // Doble red: algunos navegadores nunca llaman a ningún callback si el
        // usuario ignora el cartel de permiso.
        const guard = setTimeout(() => reject(new Error('Tardó demasiado en encontrar tu ubicación. Probá de nuevo.')), 20_000);
        navigator.geolocation.getCurrentPosition(
          (p) => { clearTimeout(guard); resolve(p); },
          (e) => { clearTimeout(guard); reject(e); },
          { enableHighAccuracy: false, timeout: 15_000, maximumAge: 300_000 },
        );
      });
      const l = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      guardarCache(l);
      setLocation(l);
    } catch (err) {
      setError(mensaje(err as GeolocationPositionError | Error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (location) return;
    let cancelado = false;
    // Si el permiso ya está concedido, no hace falta esperar un toque.
    navigator.permissions?.query({ name: 'geolocation' as PermissionName })
      .then((s) => { if (!cancelado && s.state === 'granted') void requestLocation(); })
      .catch(() => { /* Safari viejo sin Permissions API */ });
    return () => { cancelado = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestLocation]);

  return { location, loading, error, requestLocation };
}

/** Distancia haversine entre dos puntos, en km. */
export function haversineDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => deg * (Math.PI / 180);
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(km: number): string {
  if (km < 0.1) return 'Aquí mismo';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}
