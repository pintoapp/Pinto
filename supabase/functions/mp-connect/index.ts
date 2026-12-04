// ============================================================
// Conectar la cuenta de Mercado Pago de un negocio (paso 1 de OAuth).
//
// POST { business_id }  (con la sesión del dueño)
//   → { url }  la app abre esa URL; el dueño autoriza en Mercado Pago y
//              vuelve por mp-oauth, que guarda el token.
//
// Deploy: supabase functions deploy mp-connect
// ============================================================

import { admin, b64url, caller, corsHeaders, env, functionsUrl, json, sha256 } from '../_shared/mp.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!env('MP_CLIENT_ID') || !env('MP_CLIENT_SECRET')) {
    return json({ error: 'Los cobros todavía no están configurados (faltan MP_CLIENT_ID / MP_CLIENT_SECRET).' }, 503);
  }

  const user = await caller(req);
  if (!user) return json({ error: 'Iniciá sesión' }, 401);

  const { business_id } = await req.json().catch(() => ({}));
  const db = admin();
  const { data: biz } = await db.from('businesses').select('id').eq('id', business_id).eq('owner_user_id', user.id).maybeSingle();
  if (!biz) return json({ error: 'No es tu negocio' }, 403);

  const state = b64url(crypto.getRandomValues(new Uint8Array(24)));
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));

  // Estados viejos de intentos abandonados.
  await db.from('mp_oauth_states').delete().lt('created_at', new Date(Date.now() - 3600_000).toISOString());
  const { error } = await db.from('mp_oauth_states').insert({ state, business_id, user_id: user.id, code_verifier: verifier });
  if (error) return json({ error: error.message }, 500);

  const params = new URLSearchParams({
    client_id: env('MP_CLIENT_ID'),
    response_type: 'code',
    platform_id: 'mp',
    state,
    redirect_uri: `${functionsUrl()}/mp-oauth`,
  });
  if (env('MP_USE_PKCE') === 'true') {
    params.set('code_challenge', b64url(await sha256(verifier)));
    params.set('code_challenge_method', 'S256');
  }
  return json({ url: `https://auth.mercadopago.com.ar/authorization?${params}` });
});
