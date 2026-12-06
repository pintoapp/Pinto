// Genera public/manifest.webmanifest con el prefijo de ruta del build.
//
// No se usa src/app/manifest.ts: con basePath, Next 14 pone el
// <link rel="manifest"> SIN el prefijo (/manifest.webmanifest en vez de
// /Pinto/manifest.webmanifest) y en GitHub Pages da 404: Chrome no ofrece
// instalar. Se corre solo antes de `dev` y de `build` (package.json).
import { writeFileSync } from 'node:fs';

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';
// Origen público (sin barra final), p. ej. https://pintoapp.github.io
const SITE = (process.env.NEXT_PUBLIC_SITE_ORIGIN || '').replace(/\/$/, '');
const icon = (src) => `${BASE}/icons/${src}`;

const manifest = {
    id: `${BASE}/`,
    name: 'Pintó — qué hacer hoy cerca tuyo',
    short_name: 'Pintó',
    description:
      'Promos, planes con amigos, cartas y chat con los negocios de tu ciudad. Todo en un solo lugar.',
    lang: 'es-AR',
    dir: 'ltr',
    start_url: `${BASE}/?source=pwa`,
    scope: `${BASE}/`,
    display: 'standalone',
    display_override: ['window-controls-overlay', 'standalone'],
    orientation: 'portrait',
    background_color: '#0B0F14',
    theme_color: '#FF6B4A',
    categories: ['lifestyle', 'social', 'food', 'shopping'],
    // Para que la portada sepa si Pintó ya está instalada en este teléfono
    // (navigator.getInstalledRelatedApps) y no ofrezca instalarla de nuevo.
    related_applications: SITE ? [{ platform: 'webapp', url: `${SITE}${BASE}/manifest.webmanifest` }] : [],
    icons: [
      { src: icon('icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: icon('icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: icon('maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Planes', url: `${BASE}/planes/`, icons: [{ src: icon('icon-192.png'), sizes: '192x192' }] },
      { name: 'Mensajes', url: `${BASE}/mensajes/`, icons: [{ src: icon('icon-192.png'), sizes: '192x192' }] },
      { name: 'Mis pedidos y reservas', url: `${BASE}/pedidos/`, icons: [{ src: icon('icon-192.png'), sizes: '192x192' }] },
      { name: 'Panel del negocio', url: `${BASE}/negocio/`, icons: [{ src: icon('icon-192.png'), sizes: '192x192' }] },
    ],
    // Compartir una foto desde la galería directo a una publicación del
    // negocio, como en Instagram. Lo atiende el service worker (POST).
    share_target: {
      action: `${BASE}/compartir-destino/`,
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [{ name: 'media', accept: ['image/*'] }],
      },
    },
  };

writeFileSync(new URL('../public/manifest.webmanifest', import.meta.url), JSON.stringify(manifest, null, 2) + '\n');
console.log(`manifest.webmanifest generado (base: "${BASE || '/'}")`);
