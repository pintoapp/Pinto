// ============================================================
// Mercado Pago: lo común a las Edge Functions de pagos.
//
// Secrets (Supabase → Edge Functions → Secrets). Detalle en docs/PAGOS.md:
//   MP_ACCESS_TOKEN     token de producción de la cuenta de Pintó (cobra
//                       las mensualidades y Pintó Plus)
//   MP_WEBHOOK_SECRET   clave secreta de Webhooks (firma x-signature)
//   SITE_URL            https://<usuario>.github.io/Pinto (adonde vuelve el usuario)
// ============================================================

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';

export const MP_API = 'https://api.mercadopago.com';

export const env = (k: string) => Deno.env.get(k) ?? '';
export const functionsUrl = () => `${env('SUPABASE_URL')}/functions/v1`;
export const siteUrl = () => env('SITE_URL').replace(/\/+$/, '');

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

export function admin(): SupabaseClient {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
}

/** Usuario que llama, a partir de su JWT. null si no hay sesión válida. */
export async function caller(req: Request): Promise<{ id: string; email: string | null } | null> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await admin().auth.getUser(token);
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? null };
}

export async function mpFetch<T = Record<string, unknown>>(
  path: string, token: string, init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (init.idempotencyKey) headers['X-Idempotency-Key'] = init.idempotencyKey;
  const res = await fetch(`${MP_API}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data as { message?: string })?.message ?? text.slice(0, 300);
    throw new Error(`Mercado Pago ${res.status}: ${msg}`);
  }
  return data as T;
}

/**
 * Firma x-signature de los webhooks de MP:
 *   manifest = "id:<data.id>;request-id:<x-request-id>;ts:<ts>;"
 *   v1 = HMAC-SHA256(secret, manifest) en hex
 */
export async function validSignature(req: Request, dataId: string): Promise<boolean | null> {
  const secret = env('MP_WEBHOOK_SECRET');
  const header = req.headers.get('x-signature');
  if (!secret || !header) return null;   // sin firma: no se puede afirmar nada
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=') as [string, string]));
  if (!parts.ts || !parts.v1) return false;
  const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
  let manifest = `id:${id};`;
  const reqId = req.headers.get('x-request-id');
  if (reqId) manifest += `request-id:${reqId};`;
  manifest += `ts:${parts.ts};`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(manifest)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex === parts.v1;
}

