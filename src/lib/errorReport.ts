'use client';

import { supabase } from './supabase';

/**
 * Errores de la app, al panel de admin (034: log_client_error).
 *
 * Cuando Pintó se rompe en el teléfono de alguien no queda nada: ni consola
 * ni logcat. Esto manda a la base lo que se rompe (errores sueltos, promesas
 * rechazadas sin catch y lo que atrapan los error boundaries) y el admin lo
 * ve agrupado en la pestaña "Errores".
 *
 * Reglas:
 *  - Nunca tira: un fallo al reportar no puede convertirse en otro error.
 *  - El mismo mensaje no se repite durante 60 s (un render que explota en
 *    bucle manda uno, no cien).
 *  - Como mucho 10 por sesión de la página; el servidor además tiene su tope.
 *  - Se ignora el ruido conocido: el aviso de ResizeObserver, lo que tiran
 *    las extensiones del navegador y los cortes de red / abortos.
 */

const DEDUPE_MS = 60_000;
const MAX_POR_SESION = 10;

const RUIDO = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,                      // error de otro origen, sin datos
  /AbortError|The (user|operation) aborted|signal is aborted/i,
  /Failed to fetch|NetworkError|Network request failed|Load failed|network error/i,
  /ChunkLoadError|Loading chunk \d+ failed|Importing a module script failed/i,
  /Non-Error promise rejection captured/i,
];

const ORIGEN_EXTENSION = /(chrome|moz|safari(-web)?|ms-browser)-extension:\/\//i;

const vistos = new Map<string, number>();
let enviados = 0;
let iniciado = false;

/** Versión con la que se compiló (next.config.mjs: commit corto). */
export const APP_VERSION = process.env.NEXT_PUBLIC_BUILD_ID || 'dev';

function esRuido(message: string, stack?: string | null): boolean {
  if (RUIDO.some((r) => r.test(message))) return true;
  if (stack && ORIGEN_EXTENSION.test(stack)) return true;
  return false;
}

function normalizar(err: unknown): { message: string; stack: string | null } | null {
  if (err instanceof Error) return { message: `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}`, stack: err.stack ?? null };
  if (typeof err === 'string') return { message: err, stack: null };
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') {
    return { message: (err as { message: string }).message, stack: null };
  }
  return null;
}

/**
 * Reporta un error. Se puede llamar desde cualquier lado: no espera, no
 * tira y descarta el ruido.
 */
export function reportError(err: unknown, extraStack?: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    const n = normalizar(err);
    if (!n) return;
    const message = n.message.trim();
    if (!message) return;
    const stack = [n.stack, extraStack].filter(Boolean).join('\n--- componentes ---\n') || null;
    if (esRuido(message, stack)) return;

    const ahora = Date.now();
    const antes = vistos.get(message);
    if (antes && ahora - antes < DEDUPE_MS) return;
    if (enviados >= MAX_POR_SESION) return;
    vistos.set(message, ahora);
    enviados += 1;

    void Promise.resolve(supabase.rpc('log_client_error', {
      p_message: message.slice(0, 500),
      p_stack: stack ? stack.slice(0, 4000) : null,
      p_route: window.location.pathname.slice(0, 300),
      p_user_agent: (navigator.userAgent || '').slice(0, 300),
      p_app_version: APP_VERSION.slice(0, 50),
    })).catch(() => { /* reportar es lo de menos */ });
  } catch {
    /* nunca tira */
  }
}

/** Engancha window 'error' y 'unhandledrejection'. Idempotente. */
export function initErrorReporting(): void {
  if (iniciado || typeof window === 'undefined') return;
  iniciado = true;
  try {
    window.addEventListener('error', (e: ErrorEvent) => {
      // Un <img> o <script> que no carga también dispara 'error' (sin
      // ErrorEvent.message): eso no es un error de la app.
      if (!e.message && !e.error) return;
      if (e.filename && ORIGEN_EXTENSION.test(e.filename)) return;
      reportError(e.error ?? e.message);
    });
    window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
      reportError(e.reason);
    });
  } catch {
    /* nunca tira */
  }
}
