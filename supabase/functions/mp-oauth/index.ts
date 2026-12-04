// ============================================================
// Vuelta de Mercado Pago tras autorizar (paso 2 de OAuth).
//
// GET ?code=…&state=…  → canjea el código por el token del negocio, lo
// guarda en mp_accounts (tabla sin acceso desde la app) y redirige a la
// app: /negocio/cobros/?mp=ok | ?mp=error
//
// Deploy: supabase functions deploy mp-oauth --no-verify-jwt
// (MP llega sin JWT de Supabase; la autenticidad la da el `state`)
// Esta URL exacta va como "Redirect URL" en la aplicación de MP.
// ============================================================

import { admin, env, functionsUrl, oauthToken, saveAccount, siteUrl } from '../_shared/mp.ts';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const back = (status: string) => Response.redirect(`${siteUrl()}/negocio/cobros/?mp=${status}`, 302);

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) return back('cancelado');

  const db = admin();
  const { data: st } = await db.from('mp_oauth_states').select('*').eq('state', state).maybeSingle();
  if (!st) return back('error');
  await db.from('mp_oauth_states').delete().eq('state', state);
  if (Date.now() - new Date(st.created_at).getTime() > 3600_000) return back('vencido');

  try {
    const params: Record<string, string> = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${functionsUrl()}/mp-oauth`,
    };
    if (env('MP_USE_PKCE') === 'true') params.code_verifier = st.code_verifier;
    const token = await oauthToken(params);
    await saveAccount(db, st.business_id, token);
    return back('ok');
  } catch (err) {
    console.error('[mp-oauth]', err);
    return back('error');
  }
});
