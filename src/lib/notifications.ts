'use client';

import { supabase } from './supabase';
import { showLocalNotification } from './pwa';

/**
 * Respaldo por polling de las notificaciones.
 *
 * La fuente de verdad es public.notification_queue (la llenan los triggers).
 * Con push web activo esto no hace nada: el push ya entrega lo mismo. Sin
 * push (iPhone sin instalar, permiso denegado) y con la app abierta, mira la
 * cola cada 45 s y, si hay permiso de notificaciones, las muestra por el
 * service worker. La bandeja (Avisos) y el globito se actualizan igual.
 */

const POLL_INTERVAL_MS = 45_000;
const LAST_SEEN_KEY = 'pinto:lastNotificationSeen';

let pollInterval: ReturnType<typeof setInterval> | null = null;
let initialTimeout: ReturnType<typeof setTimeout> | null = null;
let pushActive = false;
const listeners = new Set<() => void>();

export function setPushActive(value: boolean) {
  pushActive = value;
}

/** Avisa a la UI (globito, bandeja) que puede haber novedades. */
export function onNotificationsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function notifyChanged() {
  listeners.forEach((fn) => { try { fn(); } catch { /* nada */ } });
}

function readLastSeen(): string {
  try {
    return localStorage.getItem(LAST_SEEN_KEY) ?? new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function writeLastSeen(iso: string) {
  try { localStorage.setItem(LAST_SEEN_KEY, iso); } catch { /* modo incógnito */ }
}

async function drainQueue(userId: string) {
  // Pestaña en segundo plano: no gastar batería ni datos.
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

  const since = readLastSeen();
  const { data, error } = await supabase
    .from('notification_queue')
    .select('id, title, body, route, created_at')
    .eq('user_id', userId)
    .gt('created_at', since)
    .order('created_at', { ascending: true })
    .limit(10);

  if (error) {
    console.warn('[notif] polling falló:', error.message);
    return;
  }
  if (!data?.length) return;

  notifyChanged();
  if (!pushActive) {
    for (const n of data) await showLocalNotification(n.title, n.body, n.route ?? null, n.id);
  }
  // Marca del reloj del servidor, no del teléfono: un desfase horario no se
  // come ni duplica avisos.
  writeLastSeen(data[data.length - 1].created_at);
}

export function startNotificationPolling(userId: string) {
  stopNotificationPolling();
  initialTimeout = setTimeout(() => { void drainQueue(userId); }, 5_000);
  pollInterval = setInterval(() => { void drainQueue(userId); }, POLL_INTERVAL_MS);
}

export function stopNotificationPolling() {
  if (initialTimeout) { clearTimeout(initialTimeout); initialTimeout = null; }
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
}
