// ============================================================
// Pintó — Envío de push web (VAPID)
//
// Reclama filas de public.notification_queue (claim_notifications, sin
// duplicados entre invocaciones concurrentes) y manda cada notificación a
// todas las suscripciones de navegador del destinatario.
//
// Secrets (Supabase Dashboard → Edge Functions → Secrets):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT  (npm run vapid)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY             (ya vienen inyectados)
//
// Despliegue:  supabase functions deploy send-push --no-verify-jwt
// La función valida ella misma que quien llama traiga la service_role key:
// con verify_jwt la anon key también pasaba y cualquiera podía invocarla.
// ============================================================

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { sendWebPush, type Vapid } from '../_shared/webpush.ts';

const BATCH_SIZE = 200;

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const bearer = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!clavesDeServicio().some((k) => timingSafeEqual(bearer, k))) {
    return Response.json({ error: 'No autorizado' }, { status: 401 });
  }

  const vapid: Vapid = {
    publicKey: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
    privateKey: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
    subject: Deno.env.get('VAPID_SUBJECT') ?? 'mailto:soporte@pinto.app',
  };
  if (!vapid.publicKey || !vapid.privateKey) {
    return Response.json({ error: 'Faltan VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (npm run vapid)' }, { status: 500 });
  }

  // Para leer la cola y las suscripciones: la service_role que inyecta Supabase.
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  const { data: pending, error: claimErr } = await supabase.rpc('claim_notifications', { p_limit: BATCH_SIZE });
  if (claimErr) return Response.json({ error: claimErr.message }, { status: 500 });
  if (!pending?.length) return Response.json({ processed: 0 });

  const userIds = [...new Set(pending.map((n: { user_id: string }) => n.user_id))];
  const [{ data: subs }, { data: counts }] = await Promise.all([
    supabase.from('web_push_subscriptions').select('id, user_id, endpoint, p256dh, auth').in('user_id', userIds),
    supabase.rpc('unread_counts', { p_users: userIds }),
  ]);

  const subsByUser = new Map<string, { id: string; endpoint: string; p256dh: string; auth: string }[]>();
  for (const s of subs ?? []) {
    const list = subsByUser.get(s.user_id) ?? [];
    list.push(s);
    subsByUser.set(s.user_id, list);
  }
  const unread = new Map<string, number>((counts ?? []).map((c: { user_id: string; unread: number }) => [c.user_id, c.unread]));

  const gone = new Set<string>();
  const failedSubs = new Set<string>();
  let sent = 0, skipped = 0, failed = 0;

  // En paralelo por notificación; cada una a todos los aparatos del usuario.
  await Promise.all(pending.map(async (n: {
    id: string; user_id: string; title: string; body: string; route: string | null; data: Record<string, unknown>;
  }) => {
    const targets = subsByUser.get(n.user_id) ?? [];
    if (targets.length === 0) {
      await supabase.from('notification_queue')
        .update({ status: 'skipped', sent_at: new Date().toISOString() }).eq('id', n.id);
      skipped++;
      return;
    }

    const type = typeof n.data?.type === 'string' ? n.data.type : 'aviso';
    const payload = {
      title: n.title,
      body: n.body,
      route: n.route ?? '/avisos',
      // Mismo tag = la notificación nueva reemplaza a la anterior del mismo hilo
      // (diez mensajes del mismo chat no son diez notificaciones).
      tag: tagFor(type, n.data),
      image: typeof n.data?.image === 'string' ? n.data.image : undefined,
      badge_count: unread.get(n.user_id) ?? undefined,
    };

    const results = await Promise.all(targets.map((t) =>
      sendWebPush(t, payload, vapid, { urgency: type.includes('chat') || type.includes('message') ? 'high' : 'normal' })));
    results.forEach((r, i) => {
      if (r.gone) gone.add(targets[i].id);
      else if (!r.ok) failedSubs.add(targets[i].id);
    });

    const anyOk = results.some((r) => r.ok);
    await supabase.from('notification_queue').update({
      status: anyOk ? 'sent' : 'failed',
      sent_at: new Date().toISOString(),
      error: anyOk ? null : results.map((r) => r.error).filter(Boolean).join(' | ').slice(0, 500),
    }).eq('id', n.id);
    if (anyOk) sent++; else failed++;
  }));

  if (gone.size) await supabase.from('web_push_subscriptions').delete().in('id', [...gone]);

  return Response.json({ processed: pending.length, sent, skipped, failed, pruned: gone.size });
});

function tagFor(type: string, data: Record<string, unknown>): string {
  const id = data?.planId ?? data?.businessId ?? data?.orderId ?? data?.reservationId ?? '';
  return `${type}:${id}`.slice(0, 64);
}

/**
 * Claves con las que la base puede llamar a esta función: la service_role
 * de siempre (JWT) y las secret keys nuevas de Supabase (sb_secret_…), que
 * llegan en SUPABASE_SECRET_KEYS. Antes solo valía la primera, y al rotar a
 * una sb_secret la base quedaba sin poder mandar avisos.
 */
function clavesDeServicio(): string[] {
  const claves = [Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''];
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS') ?? '';
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v)) claves.push(...v.map(String));
    else if (v && typeof v === 'object') claves.push(...Object.values(v as Record<string, unknown>).map(String));
    else if (typeof v === 'string') claves.push(v);
  } catch {
    claves.push(...raw.split(',').map((x) => x.trim()));
  }
  return claves.filter((k) => k.length > 20);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
