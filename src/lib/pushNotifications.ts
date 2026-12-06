'use client';

import { syncPush, detachPush } from './pwa';
import { setPushActive } from './notifications';

/**
 * Push del usuario logueado, sobre Web Push (ver src/lib/pwa.ts).
 *
 * Antes era FCM vía Capacitor. Lo que queda acá es la lista blanca de rutas
 * (la usan la bandeja y el service worker, que tiene su copia) y el enganche
 * con el login/logout.
 */

/** Rutas a las que una notificación puede navegar. Nada fuera de esta lista. */
const ALLOWED_ROUTE_PREFIXES = [
  '/planes', '/negocio', '/mensajes', '/reservas', '/fidelidad', '/campana',
  '/perfil', '/feed', '/avisos', '/pedidos', '/local', '/plus', '/explorar', '/admin',
];

/**
 * El payload viene del servidor, pero tratarlo como URL arbitraria sería una
 * redirección abierta. Solo rutas internas conocidas.
 */
export function safeRoute(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  const path = raw.split('?')[0].replace(/\/+$/, '') || '/';
  return ALLOWED_ROUTE_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) ? raw : null;
}

/**
 * Al iniciar sesión: si este aparato ya dio permiso, re-asociar la
 * suscripción al usuario actual. NO pide permiso (eso sale de un toque, en
 * la tarjeta "Activá los avisos").
 */
export async function initPushNotifications(_userId: string) {
  setPushActive(await syncPush());
}

/** Antes del signOut: después ya no habría sesión para borrar la suscripción. */
export async function unregisterPush() {
  setPushActive(false);
  await detachPush();
}
