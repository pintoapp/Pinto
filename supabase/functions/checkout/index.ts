// ============================================================
// Checkout: todo lo que se cobra en Pintó pasa por acá.
//
// POST (con la sesión del usuario) { action, ... }
//
//   plus            Suscripción mensual Pintó Plus (insignia de verificado).
//   business_plan   { business_id, plan: 'starter' | 'pro' } mensualidad del negocio.
//   cancel_subscription { kind: 'plus' | 'business_plan', business_id? }
//
// Respuesta: { url } para abrir el checkout de Mercado Pago, o { ok }.
//
// Los negocios NO venden por la app (decisión 2026-12-05: "la app lleva
// gente nomás"): lo único que se cobra es lo que va a la cuenta de Pintó.
// Las suscripciones de Mercado Pago se pagan con tarjeta de crédito, débito
// o dinero en cuenta; sin efectivo.
//
// Deploy: supabase functions deploy checkout
// ============================================================

import {
  admin, caller, corsHeaders, env, functionsUrl, json, mpFetch, siteUrl,
} from '../_shared/mp.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const user = await caller(req);
  if (!user) return json({ error: 'Iniciá sesión para continuar' }, 401);
  if (!siteUrl()) return json({ error: 'Falta configurar SITE_URL' }, 503);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Pedido inválido' }, 400); }

  try {
    switch (body.action) {
      case 'plus': return await suscribir(user, 'plus');
      case 'business_plan': return await suscribir(user, 'business_plan', body);
      case 'cancel_subscription': return await cancelar(user, body);
      default: return json({ error: 'Acción desconocida' }, 400);
    }
  } catch (err) {
    console.error('[checkout]', body.action, err);
    return json({ error: (err as Error).message || 'No se pudo procesar el pago' }, 502);
  }
});

type User = { id: string; email: string | null };

// ------------------------------------------------------------
// Suscripciones (cobra la cuenta de Pintó)
// ------------------------------------------------------------
async function suscribir(user: User, kind: 'plus' | 'business_plan', body: Record<string, unknown> = {}) {
  const platform = env('MP_ACCESS_TOKEN');
  if (!platform) return json({ error: 'Los pagos todavía no están configurados' }, 503);
  if (!user.email) return json({ error: 'Tu cuenta necesita un email para suscribirse' }, 400);
  const db = admin();

  let reason: string, amount: number, ref: string, back: string;
  // Prueba gratis de Plus: el primer cobro se corre `plus_trial_days` días.
  // Solo para quien nunca tuvo Plus (una suscripción que MP llegó a autorizar).
  let trialDays = 0;

  if (kind === 'plus') {
    const { data: cfg } = await db.from('platform_settings').select('plus_price, plus_trial_days, plus_launched_at').single();
    if (!cfg?.plus_launched_at) return json({ error: 'Pintó Plus todavía no está disponible' }, 409);
    amount = Number(cfg?.plus_price ?? 0);
    reason = 'Pintó Plus — beneficios en locales de Pintó';
    const { count: antes } = await db.from('user_subscriptions').select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).neq('status', 'pending');
    if (!antes) trialDays = Math.max(0, Number(cfg?.plus_trial_days ?? 0));
    ref = `plus:${user.id}`;
    back = `${siteUrl()}/plus/?estado=listo`;
    const { data: ya } = await db.from('user_subscriptions').select('id').eq('user_id', user.id).eq('status', 'active').maybeSingle();
    if (ya) return json({ error: 'Ya sos Pintó Plus' }, 409);
  } else {
    const businessId = String(body.business_id ?? '');
    const { data: biz } = await db.from('businesses').select('id, name').eq('id', businessId).eq('owner_user_id', user.id).maybeSingle();
    if (!biz) return json({ error: 'No es tu negocio' }, 403);
    const { data: plan } = await db.from('pricing_plans').select('slug, name, price_monthly')
      .eq('slug', String(body.plan ?? '')).eq('is_active', true).maybeSingle();
    if (!plan || Number(plan.price_monthly) <= 0) return json({ error: 'Plan inválido' }, 400);
    amount = Number(plan.price_monthly);
    reason = `Pintó ${plan.name} — ${biz.name}`;
    ref = `bplan:${businessId}:${plan.slug}`;
    back = `${siteUrl()}/negocio/plan/?estado=listo`;
  }
  if (!(amount > 0)) return json({ error: 'Precio no configurado' }, 503);

  const pre = await mpFetch<{ id: string; init_point: string }>('/preapproval', platform, {
    method: 'POST',
    body: {
      reason,
      external_reference: ref,
      payer_email: user.email,
      back_url: back,
      status: 'pending',
      auto_recurring: {
        frequency: 1, frequency_type: 'months', transaction_amount: amount, currency_id: 'ARS',
        ...(trialDays > 0 ? { start_date: new Date(Date.now() + trialDays * 86_400_000).toISOString() } : {}),
      },
      notification_url: `${functionsUrl()}/mp-webhook`,
    },
  });

  // Fila 'pending' para poder mostrar "esperando confirmación de MP".
  if (kind === 'plus') {
    await db.from('user_subscriptions').upsert({
      user_id: user.id, status: 'pending', amount, mp_preapproval_id: pre.id,
    }, { onConflict: 'mp_preapproval_id' });
  }
  return json({ url: pre.init_point });
}

async function cancelar(user: User, body: Record<string, unknown>) {
  const platform = env('MP_ACCESS_TOKEN');
  const db = admin();
  let preapprovalId: string | null = null;

  if (body.kind === 'plus') {
    const { data } = await db.from('user_subscriptions').select('mp_preapproval_id')
      .eq('user_id', user.id).in('status', ['active', 'paused']).order('created_at', { ascending: false }).limit(1).maybeSingle();
    preapprovalId = data?.mp_preapproval_id ?? null;
  } else {
    const { data: biz } = await db.from('businesses').select('id').eq('id', String(body.business_id ?? '')).eq('owner_user_id', user.id).maybeSingle();
    if (!biz) return json({ error: 'No es tu negocio' }, 403);
    const { data } = await db.from('business_subscriptions').select('mp_preapproval_id')
      .eq('business_id', biz.id).eq('status', 'active').not('mp_preapproval_id', 'is', null)
      .order('starts_at', { ascending: false }).limit(1).maybeSingle();
    preapprovalId = data?.mp_preapproval_id ?? null;
  }
  if (!preapprovalId) return json({ error: 'No encontramos una suscripción activa' }, 404);

  // El webhook de MP actualiza la fila; lo que ya se pagó sigue valiendo
  // hasta el fin del período (ends_at / current_period_end).
  await mpFetch(`/preapproval/${preapprovalId}`, platform, { method: 'PUT', body: { status: 'cancelled' } });
  return json({ ok: true });
}
