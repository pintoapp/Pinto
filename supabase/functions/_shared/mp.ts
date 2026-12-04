// ============================================================
// Mercado Pago: lo común a las Edge Functions de pagos.
//
// Secrets (Supabase → Edge Functions → Secrets). Detalle en docs/PAGOS.md:
//   MP_ACCESS_TOKEN     token de producción de la cuenta de Pintó (cobra
//                       suscripciones y recibe las comisiones)
//   MP_CLIENT_ID        "Client ID" / App ID de la aplicación de MP
//   MP_CLIENT_SECRET    "Client secret" de la aplicación
//   MP_WEBHOOK_SECRET   clave secreta de Webhooks (firma x-signature)
//   MP_USE_PKCE         'true' si activaste PKCE en la aplicación (opcional)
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

interface MpAccount { business_id: string; access_token: string; refresh_token: string | null; expires_at: string | null }

/**
 * Token del negocio, renovado si vence en menos de 30 días. Los tokens de
 * OAuth de MP duran 180 días: sin renovar, a los 6 meses el negocio deja de
 * poder cobrar sin enterarse.
 */
export async function sellerToken(db: SupabaseClient, businessId: string): Promise<string | null> {
  const { data } = await db.from('mp_accounts').select('business_id, access_token, refresh_token, expires_at')
    .eq('business_id', businessId).maybeSingle<MpAccount>();
  if (!data) return null;
  const vence = data.expires_at ? new Date(data.expires_at).getTime() : Infinity;
  if (data.refresh_token && vence - Date.now() < 30 * 86_400_000) {
    try {
      const t = await oauthToken({ grant_type: 'refresh_token', refresh_token: data.refresh_token });
      await saveAccount(db, businessId, t);
      return t.access_token;
    } catch (err) {
      console.error('[mp] no se pudo renovar el token de', businessId, err);
    }
  }
  return data.access_token;
}

export interface OAuthToken {
  access_token: string; refresh_token?: string; public_key?: string;
  user_id: number; expires_in?: number; live_mode?: boolean;
}

export async function oauthToken(params: Record<string, string>): Promise<OAuthToken> {
  const res = await fetch(`${MP_API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: env('MP_CLIENT_ID'), client_secret: env('MP_CLIENT_SECRET'), ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`OAuth MP ${res.status}: ${data.message ?? JSON.stringify(data).slice(0, 200)}`);
  return data as OAuthToken;
}

export async function saveAccount(db: SupabaseClient, businessId: string, t: OAuthToken) {
  const { error } = await db.from('mp_accounts').upsert({
    business_id: businessId,
    mp_user_id: t.user_id,
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? null,
    public_key: t.public_key ?? null,
    live_mode: t.live_mode ?? true,
    expires_at: t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256(input: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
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

export const round2 = (n: number) => Math.round(n * 100) / 100;
