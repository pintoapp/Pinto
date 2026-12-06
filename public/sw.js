// ============================================================
// PINTÓ — SERVICE WORKER
// ============================================================
// Tres trabajos:
//   1. Que la app abra al toque aunque la red esté mala (caché).
//   2. Recibir push con la app cerrada y abrir la pantalla correcta.
//   3. Recibir fotos compartidas desde la galería (share_target).
//
// Política de caché, pensada para que la app NUNCA quede trabada en una
// versión vieja (el error clásico de las PWA):
//   - /_next/static/** y los íconos: cache-first. Llevan hash en el nombre:
//     si cambian, cambia la URL, así que lo cacheado nunca está viejo.
//   - Páginas y payloads de navegación: network-first con plazo de 4 s.
//     Con red, siempre lo último; sin red o con red lenta, lo último que se vio.
//   - Supabase y cualquier otro origen: NO se tocan. Datos siempre frescos.
//
// Actualización: la versión nueva queda "esperando" y la app muestra
// "Hay una versión nueva · Actualizar". Al tocar, manda SKIP_WAITING.
//
// Interruptor de emergencia: si una versión de este archivo se porta mal,
// publicar un sw.js cuyo activate llame a self.registration.unregister().
// ============================================================

const VERSION = '3.0.0';
const STATIC_CACHE = `pinto-static-v1`;
const PAGES_CACHE = `pinto-pages-v1`;
const SHARE_CACHE = 'pinto-share';
const KEEP = new Set([STATIC_CACHE, PAGES_CACHE, SHARE_CACHE]);
const MAX_PAGES = 60;
const NETWORK_TIMEOUT_MS = 4000;

// Scope = https://host/Pinto/ en GitHub Pages, https://host/ con dominio propio.
const SCOPE = new URL(self.registration.scope);
const BASE = SCOPE.pathname.replace(/\/$/, '');

self.addEventListener('install', (event) => {
  // La primera instalación se activa sola; las siguientes esperan a que la
  // app pida el cambio (para no cambiarle el código debajo al usuario).
  event.waitUntil((async () => {
    const cache = await caches.open(PAGES_CACHE);
    try { await cache.add(new Request(`${BASE}/`, { cache: 'reload' })); } catch (_) { /* sin red */ }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !KEEP.has(n)).map((n) => caches.delete(n)));
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.enable(); } catch (_) {}
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'VERSION') event.source && event.source.postMessage({ type: 'VERSION', version: VERSION });
  if (data.type === 'SHOW_NOTIFICATION') {
    event.waitUntil(show(data.title, { body: data.body, tag: data.tag, data: { route: safeRoute(data.route) } }));
  }
});

// ------------------------------------------------------------
// Caché
// ------------------------------------------------------------

function isStatic(url) {
  return url.pathname.startsWith(`${BASE}/_next/static/`)
    || url.pathname.startsWith(`${BASE}/icons/`)
    || /\.(woff2?|png|jpg|jpeg|webp|svg|ico)$/.test(url.pathname);
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') cache.put(request, res.clone());
  return res;
}

async function trimPages() {
  const cache = await caches.open(PAGES_CACHE);
  const keys = await cache.keys();
  if (keys.length > MAX_PAGES) {
    await Promise.all(keys.slice(0, keys.length - MAX_PAGES).map((k) => cache.delete(k)));
  }
}

/** Clave de caché sin el query: /planes/detalle/?id=1 y ?id=2 son la misma página estática. */
function pageKey(url) {
  const u = new URL(url);
  const rsc = u.searchParams.has('_rsc');
  u.search = '';
  u.hash = '';
  return rsc ? `${u.href}?__rsc` : u.href;
}

async function networkFirst(event) {
  const request = event.request;
  const cache = await caches.open(PAGES_CACHE);
  const key = pageKey(request.url);

  const network = (async () => {
    const preload = event.preloadResponse ? await event.preloadResponse : null;
    const res = preload || await fetch(request);
    if (res.ok && res.type === 'basic') {
      await cache.put(key, res.clone());
      event.waitUntil(trimPages());
    }
    return res;
  })();

  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
  try {
    const fast = await Promise.race([network, timeout]);
    if (fast) return fast;
  } catch (_) { /* sin red: cae a la caché */ }

  const cached = await cache.match(key);
  if (cached) return cached;
  try {
    return await network;
  } catch (_) {
    if (request.mode === 'navigate') {
      const home = await cache.match(`${SCOPE.href}`);
      if (home) return home;
    }
    return new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Fotos que llegan desde "Compartir" del sistema.
  if (request.method === 'POST' && url.origin === SCOPE.origin && url.pathname.startsWith(`${BASE}/compartir-destino`)) {
    event.respondWith(receiveShare(request));
    return;
  }

  if (request.method !== 'GET' || url.origin !== SCOPE.origin) return;
  if (!url.pathname.startsWith(`${BASE}/`) && url.pathname !== BASE) return;
  if (url.pathname.endsWith('/sw.js')) return;

  if (isStatic(url)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  event.respondWith(networkFirst(event));
});

// ------------------------------------------------------------
// Share target: guarda la imagen y abre el editor de publicación
// ------------------------------------------------------------

async function receiveShare(request) {
  try {
    const form = await request.formData();
    const cache = await caches.open(SHARE_CACHE);
    const files = form.getAll('media').filter((f) => f && typeof f === 'object');
    await Promise.all((await cache.keys()).map((k) => cache.delete(k)));
    let i = 0;
    for (const file of files.slice(0, 10)) {
      await cache.put(`${BASE}/__share/${i++}`, new Response(file, { headers: { 'Content-Type': file.type || 'image/jpeg' } }));
    }
    const text = [form.get('title'), form.get('text'), form.get('url')].filter(Boolean).join('\n');
    await cache.put(`${BASE}/__share/meta`, new Response(JSON.stringify({ count: i, text }), { headers: { 'Content-Type': 'application/json' } }));
  } catch (_) { /* si falla, igual abre el editor vacío */ }
  return Response.redirect(`${BASE}/negocio/publicar/?compartido=1`, 303);
}

// ------------------------------------------------------------
// Push
// ------------------------------------------------------------

const ALLOWED = [
  '/planes', '/negocio', '/mensajes', '/reservas', '/fidelidad', '/campana',
  '/perfil', '/feed', '/avisos', '/pedidos', '/local', '/plus', '/explorar', '/admin',
];

/** El payload viene del servidor, pero una URL arbitraria sería una redirección abierta. */
function safeRoute(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  const path = raw.split('?')[0];
  return ALLOWED.some((p) => path === p || path.startsWith(`${p}/`)) ? raw : '/';
}

/** /planes/chat?id=1 → https://host/Pinto/planes/chat/?id=1 (export estático con barra final). */
function absolute(route) {
  const [path, query] = route.split('?');
  const withSlash = path.endsWith('/') ? path : `${path}/`;
  return `${SCOPE.origin}${BASE}${withSlash}${query ? `?${query}` : ''}`;
}

function show(title, options) {
  return self.registration.showNotification(title || 'Pintó', {
    icon: `${BASE}/icons/icon-192.png`,
    badge: `${BASE}/icons/badge-96.png`,
    vibrate: [120, 60, 120],
    ...options,
  });
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const route = safeRoute(data.route);
  const tag = data.tag || undefined;

  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach((c) => c.postMessage({ type: 'PUSH_RECEIVED', route, tag }));

    if (typeof data.badge_count === 'number' && self.navigator.setAppBadge) {
      try {
        if (data.badge_count > 0) await self.navigator.setAppBadge(data.badge_count);
        else await self.navigator.clearAppBadge();
      } catch (_) {}
    }

    // Todo push TIENE que mostrar una notificación: Safari revoca la
    // suscripción después de unos pocos push silenciosos.
    await show(data.title, {
      body: data.body || '',
      image: data.image || undefined,
      tag,
      renotify: !!tag,
      data: { route },
      actions: Array.isArray(data.actions) ? data.actions.slice(0, 2) : undefined,
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const route = safeRoute(event.notification.data && event.notification.data.route);
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = list.find((c) => c.url.startsWith(SCOPE.href));
    if (client) {
      await client.focus();
      // Navegación del lado del cliente: sin recargar la app.
      client.postMessage({ type: 'NAVIGATE', route });
      return;
    }
    await self.clients.openWindow(absolute(route));
  })());
});

// El navegador rotó la suscripción. El worker no tiene sesión, así que el
// endpoint viejo identifica al dispositivo (es secreto: solo lo conoce él).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const old = event.oldSubscription;
    let sub = event.newSubscription;
    const cfg = await getConfig();
    if (!cfg) return;
    if (!sub) {
      const key = (old && old.options && old.options.applicationServerKey) || b64uToBytes(cfg.vapid);
      sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    if (!old) return;
    const json = sub.toJSON();
    await fetch(`${cfg.url}/rest/v1/rpc/rotate_web_push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.anon, Authorization: `Bearer ${cfg.anon}` },
      body: JSON.stringify({
        p_old_endpoint: old.endpoint,
        p_endpoint: json.endpoint,
        p_p256dh: json.keys.p256dh,
        p_auth: json.keys.auth,
      }),
    });
  })());
});

// La app guarda acá la URL de Supabase, la anon key y la clave VAPID para
// que el worker pueda re-suscribirse sin la app abierta.
async function getConfig() {
  try {
    const cache = await caches.open(SHARE_CACHE);
    const res = await cache.match(`${BASE}/__config`);
    return res ? await res.json() : null;
  } catch (_) {
    return null;
  }
}

function b64uToBytes(b64u) {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
