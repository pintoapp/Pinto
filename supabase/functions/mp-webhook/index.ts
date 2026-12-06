// ============================================================
// Webhook de Mercado Pago.
//
// Nunca se confía en el cuerpo de la notificación: con el id que trae se
// vuelve a consultar la API de MP con el token que corresponde, y lo que
// diga MP es lo que vale. La firma x-signature se revisa si está presente,
// pero una firma inválida solo queda en el log: la verdad es la API de MP.
//
// Tipos que se atienden:
//   subscription_preapproval         alta/baja/pausa de una suscripción
//   subscription_authorized_payment  cada cobro mensual de una suscripción
//
// Deploy: supabase functions deploy mp-webhook --no-verify-jwt
// ============================================================

import { admin, env, json, mpFetch, validSignature } from '../_shared/mp.ts';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* algunas notificaciones vienen solo por query */ }

  const type = String(body.type ?? body.topic ?? url.searchParams.get('type') ?? url.searchParams.get('topic') ?? '');
  const dataId = String((body.data as { id?: string })?.id ?? url.searchParams.get('data.id') ?? url.searchParams.get('id') ?? '');
  if (!type || !dataId) return json({ ignored: true });

  // La firma no decide nada: con el id se vuelve a consultar a MP con nuestro
  // token y solo vale lo que conteste MP (un id ajeno o inventado no trae
  // nada nuestro). Rechazar por firma dejaba afuera cobros reales: MP firma
  // distinto algunas notificaciones de suscripciones y el 2026-12-06 la
  // primera suscripción real llegó con "firma inválida". Queda en el log.
  if ((await validSignature(req, dataId)) === false) {
    console.warn('[mp-webhook] firma inválida (se procesa igual, se verifica contra la API de MP)', type, dataId);
  }

  try {
    // 'payment' suelto ya no interesa: eran los pedidos. Los cobros de las
    // suscripciones llegan como authorized_payment.
    if (type === 'subscription_preapproval' || type === 'preapproval') await onPreapproval(dataId);
    else if (type === 'subscription_authorized_payment' || type === 'authorized_payment') await onAuthorizedPayment(dataId);
    return json({ ok: true });
  } catch (err) {
    // 500 → MP reintenta más tarde (hasta varios días). Bien para errores transitorios.
    console.error('[mp-webhook]', type, dataId, err);
    return json({ error: String(err) }, 500);
  }
});

// ------------------------------------------------------------
// Suscripciones
// ------------------------------------------------------------
interface MpPreapproval {
  id: string; status: 'pending' | 'authorized' | 'paused' | 'cancelled'; external_reference: string;
  next_payment_date?: string; auto_recurring?: { transaction_amount: number };
}

async function onPreapproval(preapprovalId: string) {
  const db = admin();
  const pre = await mpFetch<MpPreapproval>(`/preapproval/${preapprovalId}`, env('MP_ACCESS_TOKEN'));
  const ref = pre.external_reference ?? '';
  const amount = Number(pre.auto_recurring?.transaction_amount ?? 0);
  const periodEnd = pre.next_payment_date ?? null;

  // MP: authorized = activa. Para nosotros 'active'. Lo cancelado sigue
  // valiendo hasta el fin del período ya pagado.
  const status = pre.status === 'authorized' ? 'active' : pre.status;

  if (ref.startsWith('plus:')) {
    const userId = ref.slice(5);
    const { error } = await db.from('user_subscriptions').upsert({
      user_id: userId, status, amount, mp_preapproval_id: pre.id,
      current_period_end: periodEnd, updated_at: new Date().toISOString(),
    }, { onConflict: 'mp_preapproval_id' });
    if (error) throw error;
  } else if (ref.startsWith('bplan:')) {
    const [, businessId, slug] = ref.split(':');
    const { data: plan } = await db.from('pricing_plans').select('id').eq('slug', slug).single();
    if (!plan) throw new Error(`plan ${slug} inexistente`);
    const row = {
      business_id: businessId, plan_id: plan.id, amount, mp_preapproval_id: pre.id,
      status: status === 'pending' ? 'pending' : status,
      ends_at: periodEnd,
      updated_at: new Date().toISOString(),
    };
    const { data: existing } = await db.from('business_subscriptions').select('id').eq('mp_preapproval_id', pre.id).maybeSingle();
    const { error } = existing
      ? await db.from('business_subscriptions').update(row).eq('id', existing.id)
      : await db.from('business_subscriptions').insert(row);
    if (error) throw error;

    // Cambio de plan: la suscripción vieja del mismo negocio se cancela en MP.
    if (status === 'active') {
      const { data: viejas } = await db.from('business_subscriptions').select('id, mp_preapproval_id')
        .eq('business_id', businessId).eq('status', 'active').neq('mp_preapproval_id', pre.id);
      for (const v of viejas ?? []) {
        if (v.mp_preapproval_id) {
          await mpFetch(`/preapproval/${v.mp_preapproval_id}`, env('MP_ACCESS_TOKEN'), { method: 'PUT', body: { status: 'cancelled' } })
            .catch((e) => console.warn('[mp-webhook] no se pudo cancelar la suscripción vieja', e));
        }
        await db.from('business_subscriptions').update({ status: 'cancelled', ends_at: new Date().toISOString() }).eq('id', v.id);
      }
    }
  }
}

interface MpAuthorizedPayment {
  id: number; preapproval_id: string; transaction_amount: number; status: string;
  payment?: { id: number; status: string; status_detail?: string };
}

async function onAuthorizedPayment(id: string) {
  const db = admin();
  const ap = await mpFetch<MpAuthorizedPayment>(`/authorized_payments/${id}`, env('MP_ACCESS_TOKEN'));
  const pre = await mpFetch<MpPreapproval>(`/preapproval/${ap.preapproval_id}`, env('MP_ACCESS_TOKEN'));
  const ref = pre.external_reference ?? '';
  const isPlus = ref.startsWith('plus:');
  const status = ap.payment?.status ?? ap.status;

  await db.from('payments').upsert({
    kind: isPlus ? 'plus' : 'business_plan',
    business_id: isPlus ? null : ref.split(':')[1],
    user_id: isPlus ? ref.slice(5) : null,
    amount: ap.transaction_amount,
    platform_fee: ap.transaction_amount,
    mp_payment_id: String(ap.payment?.id ?? `ap-${ap.id}`),
    status,
    status_detail: ap.payment?.status_detail ?? null,
    raw: ap as unknown as Record<string, unknown>,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'mp_payment_id' });

  // Cada cobro aprobado corre el fin del período: así el negocio sigue
  // visible y verificado. Un cobro rechazado no corre nada, y al vencer el
  // período más la gracia, se oculta solo.
  await onPreapproval(ap.preapproval_id);
}
