// ============================================================
// Checkout: todo lo que se cobra en Pintó pasa por acá.
//
// POST (con la sesión del usuario) { action, ... }
//
//   order           { business_id, items:[{product_id, qty}], notes?, fulfillment? }
//                   Pedido a un negocio. Precios desde la base (nunca del
//                   cliente). Se cobra con el token del NEGOCIO y
//                   marketplace_fee = comisión de Pintó.
//   plus            Suscripción mensual Pintó Plus (insignia de verificado).
//   business_plan   { business_id, plan: 'starter' | 'pro' } mensualidad del negocio.
//   cancel_subscription { kind: 'plus' | 'business_plan', business_id? }
//   refund_order    { order_id }  el negocio devuelve un pedido pagado.
//
// Respuesta: { url } para abrir el checkout de Mercado Pago, o { ok }.
//
// Medios de pago en pedidos: crédito, débito, dinero en cuenta y Mercado
// Crédito. Sin efectivo (Rapipago/Pago Fácil): tarda en acreditarse y un
// pedido para retirar ya no puede esperar días.
//
// Deploy: supabase functions deploy checkout
// ============================================================

import {
  admin, caller, corsHeaders, env, functionsUrl, json, mpFetch, round2, sellerToken, siteUrl,
} from '../_shared/mp.ts';

const EXCLUDED_TYPES = [{ id: 'ticket' }, { id: 'atm' }];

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
      case 'order': return await crearPedido(user, body);
      case 'plus': return await suscribir(user, 'plus');
      case 'business_plan': return await suscribir(user, 'business_plan', body);
      case 'cancel_subscription': return await cancelar(user, body);
      case 'refund_order': return await reembolsar(user, body);
      default: return json({ error: 'Acción desconocida' }, 400);
    }
  } catch (err) {
    console.error('[checkout]', body.action, err);
    return json({ error: (err as Error).message || 'No se pudo procesar el pago' }, 502);
  }
});

type User = { id: string; email: string | null };

// ------------------------------------------------------------
// Pedido a un negocio
// ------------------------------------------------------------
async function crearPedido(user: User, body: Record<string, unknown>) {
  const db = admin();
  const businessId = String(body.business_id ?? '');
  const items = Array.isArray(body.items) ? body.items as { product_id: string; qty: number }[] : [];
  if (!items.length || items.length > 40) return json({ error: 'El carrito está vacío' }, 400);

  const { data: biz } = await db.from('businesses')
    .select('id, name, owner_user_id, status, listed_until').eq('id', businessId).maybeSingle();
  if (!biz || biz.status !== 'active' || new Date(biz.listed_until) < new Date()) {
    return json({ error: 'Este negocio no está tomando pedidos' }, 409);
  }
  if (biz.owner_user_id === user.id) return json({ error: 'No podés comprarle a tu propio negocio' }, 400);

  const token = await sellerToken(db, businessId);
  if (!token) return json({ error: 'Este negocio todavía no habilitó los pagos en Pintó' }, 409);

  const ids = [...new Set(items.map((i) => i.product_id))];
  const { data: products } = await db.from('products')
    .select('id, name, price, is_available, image_url').eq('business_id', businessId).in('id', ids);
  const byId = new Map((products ?? []).map((p) => [p.id, p]));

  const lineas = [];
  for (const it of items) {
    const p = byId.get(it.product_id);
    const qty = Math.floor(Number(it.qty));
    if (!p || !p.is_available) return json({ error: 'Uno de los productos ya no está disponible. Revisá el carrito.' }, 409);
    if (!(qty >= 1 && qty <= 99)) return json({ error: 'Cantidad inválida' }, 400);
    lineas.push({ p, qty, total: round2(Number(p.price) * qty) });
  }

  const subtotal = round2(lineas.reduce((n, l) => n + l.total, 0));
  const { data: cfg } = await db.from('platform_settings').select('commission_pct').single();
  const pct = Number(cfg?.commission_pct ?? 8);
  const comision = round2(subtotal * pct / 100);

  const { data: order, error } = await db.from('orders').insert({
    business_id: businessId,
    user_id: user.id,
    subtotal,
    commission_pct: pct,
    commission_amount: comision,
    total: subtotal,
    notes: typeof body.notes === 'string' ? body.notes.slice(0, 300) : null,
    fulfillment: body.fulfillment === 'dine_in' ? 'dine_in' : 'pickup',
  }).select('id, code').single();
  if (error) throw error;

  const { error: itemsErr } = await db.from('order_items').insert(lineas.map((l) => ({
    order_id: order.id, product_id: l.p.id, name: l.p.name, unit_price: l.p.price, qty: l.qty, line_total: l.total,
  })));
  if (itemsErr) throw itemsErr;

  const volver = `${siteUrl()}/pedidos/?id=${order.id}`;
  const pref = await mpFetch<{ id: string; init_point: string }>('/checkout/preferences', token, {
    method: 'POST',
    idempotencyKey: order.id,
    body: {
      items: lineas.map((l) => ({
        id: l.p.id, title: l.p.name.slice(0, 120), quantity: l.qty, unit_price: Number(l.p.price), currency_id: 'ARS',
        picture_url: l.p.image_url ?? undefined,
      })),
      marketplace_fee: comision,
      external_reference: `order:${order.id}`,
      notification_url: `${functionsUrl()}/mp-webhook?b=${businessId}`,
      back_urls: { success: volver, pending: volver, failure: volver },
      auto_return: 'approved',
      statement_descriptor: 'PINTO',
      payment_methods: { excluded_payment_types: EXCLUDED_TYPES, installments: 12 },
      expires: true,
      expiration_date_to: new Date(Date.now() + 3600_000).toISOString(),
      metadata: { order_id: order.id, kind: 'order' },
    },
  });

  await db.from('orders').update({ mp_preference_id: pref.id }).eq('id', order.id);
  return json({ url: pref.init_point, order_id: order.id, code: order.code });
}

// ------------------------------------------------------------
// Suscripciones (cobra la cuenta de Pintó)
// ------------------------------------------------------------
async function suscribir(user: User, kind: 'plus' | 'business_plan', body: Record<string, unknown> = {}) {
  const platform = env('MP_ACCESS_TOKEN');
  if (!platform) return json({ error: 'Los pagos todavía no están configurados' }, 503);
  if (!user.email) return json({ error: 'Tu cuenta necesita un email para suscribirse' }, 400);
  const db = admin();

  let reason: string, amount: number, ref: string, back: string;

  if (kind === 'plus') {
    const { data: cfg } = await db.from('platform_settings').select('plus_price').single();
    amount = Number(cfg?.plus_price ?? 0);
    reason = 'Pintó Plus — insignia de verificado';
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
      auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: amount, currency_id: 'ARS' },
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

// ------------------------------------------------------------
// Devolución de un pedido (la pide el negocio)
// ------------------------------------------------------------
async function reembolsar(user: User, body: Record<string, unknown>) {
  const db = admin();
  const { data: order } = await db.from('orders').select('id, business_id, status, mp_payment_id').eq('id', String(body.order_id ?? '')).maybeSingle();
  if (!order) return json({ error: 'Pedido inexistente' }, 404);
  const { data: biz } = await db.from('businesses').select('id').eq('id', order.business_id).eq('owner_user_id', user.id).maybeSingle();
  if (!biz) return json({ error: 'No es tu negocio' }, 403);
  if (!['paid', 'accepted', 'ready'].includes(order.status) || !order.mp_payment_id) {
    return json({ error: 'Este pedido no se puede devolver' }, 409);
  }
  const token = await sellerToken(db, order.business_id);
  if (!token) return json({ error: 'Tu cuenta de Mercado Pago está desconectada' }, 409);

  // Reembolso total: MP devuelve también la comisión de Pintó en proporción.
  await mpFetch(`/v1/payments/${order.mp_payment_id}/refunds`, token, { method: 'POST', body: {}, idempotencyKey: `refund-${order.id}` });
  await db.from('orders').update({ status: 'refunded', updated_at: new Date().toISOString() }).eq('id', order.id);
  return json({ ok: true });
}
