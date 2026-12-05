'use client';

/**
 * PWA: instalación, actualización y push web.
 *
 * Reemplaza a Capacitor. Las reglas de plataforma que codifica (las mismas
 * que la PWA de SouthFit, ya probadas en la calle):
 *  - Android (Chrome, Samsung, Edge): push en el navegador y en la app
 *    instalada. Chrome dispara `beforeinstallprompt` → botón "Instalar".
 *  - iPhone: push SOLO con iOS 16.4+ y SOLO con la app agregada a inicio
 *    (Compartir → "Agregar a inicio"). Safari no tiene prompt: hay que guiar.
 *  - El pedido de permiso tiene que salir de un toque (iOS y Firefox lo
 *    ignoran si no), así que enablePush() va dentro de un onClick.
 */

import { supabase } from './supabase';

export const BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';
const VAPID = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '';

type Listener = () => void;
const listeners = new Set<Listener>();
let deferredInstall: (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }) | null = null;
let waitingWorker: ServiceWorker | null = null;
let started = false;
let installedNow = false;

function emit() {
  listeners.forEach((fn) => { try { fn(); } catch { /* un listener roto no corta a los demás */ } });
}
export function onPwaChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const ua = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent || '');
export const isIOS = () =>
  /iPad|iPhone|iPod/.test(ua()) ||
  (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = () => /Android/i.test(ua());
export const isMobile = () => isAndroid() || isIOS();
/** Navegadores embebidos (WhatsApp, Instagram, Facebook): no instalan ni reciben push. */
export const isInAppBrowser = () => /FBAN|FBAV|Instagram|WhatsApp|Line\/|; wv\)/i.test(ua());

/**
 * Navegadores de Android que NO instalan PWA ni reciben push: el de Xiaomi
 * (viene por defecto en Redmi/POCO y es muy común acá), el de Huawei, Oppo
 * (HeyTap), Vivo, UC, Opera Mini. Para esos, lo único que sirve es abrir la
 * misma página en Chrome.
 *
 * Chrome, Samsung Internet, Edge, Brave y Firefox sí instalan: no entran acá.
 */
export const isLimitedAndroidBrowser = () =>
  isAndroid() && /MiuiBrowser|XiaoMi|HuaweiBrowser|HeyTapBrowser|OppoBrowser|VivoBrowser|UCBrowser|Opera Mini|OPR\/|Quark|baidu/i.test(ua());

export const isSamsungBrowser = () => /SamsungBrowser/i.test(ua());
export const isFirefoxAndroid = () => isAndroid() && /Firefox/i.test(ua());

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches
    || (window.navigator as unknown as { standalone?: boolean }).standalone === true;
}

function iosVersion(): number | null {
  const m = ua().match(/OS (\d+)_(\d+)/);
  return m ? parseFloat(`${m[1]}.${m[2]}`) : null;
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// ------------------------------------------------------------
// Arranque: registrar el worker, escuchar instalación y versiones nuevas
// ------------------------------------------------------------

export function startPwa(onNavigate: (route: string) => void, onPush: (route: string) => void): () => void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return () => {};

  const onMessage = (e: MessageEvent) => {
    const d = e.data || {};
    if (d.type === 'NAVIGATE' && typeof d.route === 'string') onNavigate(d.route);
    if (d.type === 'PUSH_RECEIVED' && typeof d.route === 'string') onPush(d.route);
  };
  navigator.serviceWorker.addEventListener('message', onMessage);

  if (!started) {
    started = true;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstall = e as typeof deferredInstall;
      emit();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstall = null;
      installedNow = true;
      emit();
    });

    // En desarrollo el worker cachearía los chunks de HMR: solo en build.
    if (process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register(`${BASE}/sw.js`, { scope: `${BASE}/` }).then((reg) => {
        const track = (w: ServiceWorker | null) => {
          if (!w) return;
          w.addEventListener('statechange', () => {
            if (w.state === 'installed' && navigator.serviceWorker.controller) {
              waitingWorker = w;
              emit();
            }
          });
        };
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorker = reg.waiting;
          emit();
        }
        track(reg.installing);
        reg.addEventListener('updatefound', () => track(reg.installing));
        // Una app instalada puede quedar abierta días: buscar versión nueva
        // cada vez que vuelve a primer plano.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') void reg.update().catch(() => {});
        });
        void saveWorkerConfig();
      }).catch((err) => console.warn('[pwa] no se pudo registrar el service worker:', err));

      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading || !waitingWorker) return;
        reloading = true;
        window.location.reload();
      });
    }
  }

  return () => navigator.serviceWorker.removeEventListener('message', onMessage);
}

/** El worker necesita esto para re-suscribirse solo cuando el navegador rota la suscripción. */
async function saveWorkerConfig() {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon || !VAPID) return;
    const cache = await caches.open('pinto-share');
    await cache.put(`${BASE}/__config`, new Response(JSON.stringify({ url, anon, vapid: VAPID }), {
      headers: { 'Content-Type': 'application/json' },
    }));
  } catch { /* sin Cache Storage (modo privado): solo se pierde la re-suscripción automática */ }
}

export const updateAvailable = () => waitingWorker !== null;
export function applyUpdate() {
  waitingWorker?.postMessage({ type: 'SKIP_WAITING' });
}

// ------------------------------------------------------------
// Instalación
// ------------------------------------------------------------

/** Se instaló durante esta visita (botón o menú del navegador: dispara `appinstalled`). */
export const justInstalled = () => installedNow;

/**
 * ¿Pintó ya está instalada en este teléfono, aunque ahora se abrió en el
 * navegador? Solo Chrome de Android lo sabe (related_applications del
 * manifest); el resto devuelve false y se ofrece instalar igual.
 */
export async function alreadyInstalled(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & { getInstalledRelatedApps?: () => Promise<unknown[]> };
    if (!nav.getInstalledRelatedApps) return false;
    return (await nav.getInstalledRelatedApps()).length > 0;
  } catch { return false; }
}

export const canPromptInstall = () => deferredInstall !== null && !isStandalone();

export async function promptInstall(): Promise<boolean> {
  if (!deferredInstall) return false;
  await deferredInstall.prompt();
  const { outcome } = await deferredInstall.userChoice;
  deferredInstall = null;
  emit();
  return outcome === 'accepted';
}

/**
 * Qué tiene que ofrecer la UI para instalar:
 *  'installed'  ya corre instalada
 *  'prompt'     Chrome/Edge/Samsung: un toque
 *  'ios'        Safari de iPhone: guía Compartir → Agregar a inicio
 *  'ios-other'  Chrome/otro en iPhone: hay que abrir en Safari
 *  'in-app'     navegador de WhatsApp/Instagram: abrir en el navegador
 *  'use-chrome' navegador de Xiaomi/Huawei/Oppo…: no instala, abrir en Chrome
 *  'manual'     Android sin prompt todavía (o Firefox/Samsung): menú → Instalar
 *  'desktop'    computadora
 */
export type InstallMode = 'installed' | 'prompt' | 'ios' | 'ios-other' | 'in-app' | 'use-chrome' | 'manual' | 'desktop';

export function installMode(): InstallMode {
  if (typeof window === 'undefined') return 'desktop';
  if (isStandalone()) return 'installed';
  if (isInAppBrowser()) return 'in-app';
  if (isIOS()) return /CriOS|FxiOS|EdgiOS/.test(ua()) && (iosVersion() ?? 0) < 16.4 ? 'ios-other' : 'ios';
  if (isLimitedAndroidBrowser()) return 'use-chrome';
  if (canPromptInstall()) return 'prompt';
  if (isAndroid()) return 'manual';
  return 'desktop';
}

/** Android: reabre la página actual en Chrome (desde el navegador de WhatsApp, Xiaomi, etc.). */
export function openInChrome() {
  const { host, pathname, search } = window.location;
  const store = 'https://play.google.com/store/apps/details?id=com.android.chrome';
  window.location.href = `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;`
    + `S.browser_fallback_url=${encodeURIComponent(store)};end`;
}

// ------------------------------------------------------------
// Push web (VAPID)
// ------------------------------------------------------------

/**
 *  'unsupported'  navegador o iOS viejo
 *  'use-chrome'   navegador de Android sin push (Xiaomi, Huawei…): abrir en Chrome
 *  'ios-install'  iPhone en Safari: primero agregar a inicio
 *  'no-config'    falta NEXT_PUBLIC_VAPID_PUBLIC_KEY en el build
 *  'denied'       el usuario bloqueó las notificaciones
 *  'enable'       se puede pedir permiso
 *  'enabled'      suscripto en este dispositivo
 */
export type PushState = 'unsupported' | 'use-chrome' | 'ios-install' | 'no-config' | 'denied' | 'enable' | 'enabled';

async function readyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  // serviceWorker.ready no resuelve nunca si el worker no se registró: no colgar la UI.
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((r) => setTimeout(() => r(null), 4000)),
  ]);
}

export async function pushState(): Promise<PushState> {
  if (typeof window === 'undefined') return 'unsupported';
  if (isIOS() && !isStandalone()) {
    const v = iosVersion();
    return v !== null && v < 16.4 ? 'unsupported' : 'ios-install';
  }
  if (isLimitedAndroidBrowser() || (isAndroid() && !isStandalone() && !pushSupported())) return 'use-chrome';
  if (!pushSupported()) return 'unsupported';
  if (!VAPID) return 'no-config';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await readyRegistration();
  if (!reg) return 'enable';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'enabled' : 'enable';
}

function b64uToBytes(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function platform(): string {
  return isIOS() ? 'ios' : isAndroid() ? 'android' : 'desktop';
}

async function saveSubscription(sub: PushSubscription) {
  const json = sub.toJSON();
  const { error } = await supabase.rpc('register_web_push', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_platform: platform(),
  });
  if (error) throw new Error(`No se pudo guardar la suscripción: ${error.message}`);
}

async function subscribe(reg: ServiceWorkerRegistration): Promise<PushSubscription> {
  const key = b64uToBytes(VAPID);
  let sub = await reg.pushManager.getSubscription();
  // Una suscripción hecha con otra clave del servidor no recibe nuestros push.
  const cur = sub?.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && cur && (cur.length !== key.length || cur.some((b, i) => b !== key[i]))) {
    await sub.unsubscribe();
    sub = null;
  }
  return sub ?? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
}

/** Tiene que llamarse desde un toque. Tira Error con un mensaje para mostrar. */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error('Este navegador no soporta notificaciones.');
  if (!VAPID) throw new Error('Las notificaciones todavía no están configuradas en esta versión.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    emit();
    throw new Error(perm === 'denied'
      ? 'Bloqueaste las notificaciones. Activalas desde los ajustes del navegador.'
      : 'No se activaron las notificaciones.');
  }
  const reg = await readyRegistration();
  if (!reg) throw new Error('La app todavía se está instalando. Probá de nuevo en unos segundos.');
  const sub = await subscribe(reg);
  // Sin sesión (la pantalla de avisos aparece antes del login) el permiso y
  // la suscripción quedan en el navegador; syncPush() la asocia a la cuenta
  // apenas la persona entra.
  const { data } = await supabase.auth.getSession();
  if (data.session) await saveSubscription(sub);
  emit();
}

/**
 * En cada arranque con sesión: si el dispositivo ya tiene permiso, re-asociar
 * la suscripción al usuario ACTUAL (otro login en el mismo teléfono, o una
 * limpieza del servidor). No pide permiso: si no lo hay, no hace nada.
 */
export async function syncPush(): Promise<boolean> {
  try {
    if (!pushSupported() || !VAPID || Notification.permission !== 'granted') return false;
    const reg = await readyRegistration();
    if (!reg) return false;
    await saveSubscription(await subscribe(reg));
    return true;
  } catch (err) {
    console.warn('[push] sync:', err);
    return false;
  }
}

/** Antes de cerrar sesión: que el próximo en este teléfono no reciba nuestros avisos. */
export async function detachPush(): Promise<void> {
  try {
    if (!pushSupported()) return;
    const reg = await navigator.serviceWorker.getRegistration(`${BASE}/`);
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) await supabase.rpc('unregister_web_push', { p_endpoint: sub.endpoint });
    await setBadge(0);
  } catch { /* cerrar sesión no puede fallar por esto */ }
}

/** Globito en el ícono de la app instalada (Android/desktop; iOS 16.4+ instalada). */
export async function setBadge(n: number): Promise<void> {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try {
    if (n > 0) await nav.setAppBadge?.(n);
    else await nav.clearAppBadge?.();
  } catch { /* sin permiso o sin soporte */ }
}

/** Notificación local (el respaldo por polling cuando no hay push). */
export async function showLocalNotification(title: string, body: string, route: string | null, tag?: string) {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return false;
    const reg = await readyRegistration();
    if (!reg?.active) return false;
    reg.active.postMessage({ type: 'SHOW_NOTIFICATION', title, body, route, tag });
    return true;
  } catch {
    return false;
  }
}
