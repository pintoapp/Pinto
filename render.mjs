// Uso: node render.mjs posts/2026-12-05
// Lee <dir>/post.json y genera <dir>/imagen.jpg (1080x1350, JPEG: Instagram no acepta PNG por API).
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.argv[2];
if (!dir) { console.error('Uso: node render.mjs posts/AAAA-MM-DD'); process.exit(1); }
const post = JSON.parse(readFileSync(join(dir, 'post.json'), 'utf8'));
const plantilla = pathToFileURL(resolve('plantillas', `${post.plantilla || 'post'}.html`)).href;

delete process.env.DISPLAY; // en contenedores sin pantalla, DISPLAY hace caer a Chromium
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
await page.addInitScript(p => { window.POST = p; }, post.placa);
await page.goto(plantilla, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: join(dir, 'imagen.jpg'), type: 'jpeg', quality: 92 });
await browser.close();
console.log(`OK: ${join(dir, 'imagen.jpg')}`);
