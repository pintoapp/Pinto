-- ============================================================
-- PINTÓ — 021: Agujeros de seguridad + push web (PWA)
--
-- Auditoría 2026-12. Idempotente: se puede correr dos veces.
--
-- ⚠️  DESPUÉS DE APLICAR ESTA MIGRACIÓN: ROTAR LA SERVICE_ROLE KEY.
--     push_request_headers() le devolvía la service_role key a cualquiera
--     que tuviera la anon key (que es pública: viaja en la web). Hay que
--     asumir que se filtró. Supabase Dashboard → Project Settings → API Keys
--     → generar una nueva secret key, y actualizar el secret
--     'service_role_key' de Vault (ver docs/PWA.md).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Funciones internas que NO pueden ser RPC públicos
--
-- En Supabase toda función de public es ejecutable por anon y
-- authenticated por los default privileges. Un REVOKE FROM public no
-- alcanza: hay que sacárselo explícitamente a cada rol.
-- ------------------------------------------------------------

DO $revoke$
DECLARE
  f text;
  internas text[] := ARRAY[
    'public.push_request_headers()',
    'public.push_endpoint_url()',
    'public.enqueue_notification(uuid,text,text,text,jsonb)',
    'public.sweep_notifications()',
    'public.run_all_cleanups()',
    'public.maybe_verify_business(uuid)',
    'public.cleanup_old_messages()',
    'public.dispatch_push()'
  ];
BEGIN
  FOREACH f IN ARRAY internas LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, authenticated', f);
    EXCEPTION WHEN undefined_function THEN
      RAISE NOTICE 'no existe %, se saltea', f;
    END;
  END LOOP;

  -- Todas las cleanup_* y notify_* (los nombres exactos cambiaron entre
  -- migraciones): se buscan en el catálogo.
  FOR f IN
    SELECT p.oid::regprocedure::text
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND (p.proname LIKE 'cleanup\_%' OR p.proname LIKE 'notify\_%')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, authenticated', f);
  END LOOP;
END;
$revoke$;

-- cleanup_old_messages era SECURITY DEFINER sin search_path.
DO $sp$
BEGIN
  ALTER FUNCTION public.cleanup_old_messages() SET search_path = '';
EXCEPTION WHEN undefined_function THEN NULL;
END;
$sp$;

-- ------------------------------------------------------------
-- 2. checkins / redemptions: solo los escribe redeem_reservation
--
-- La policy de INSERT pedía solo "estar logueado": cualquiera insertaba
-- check-ins a nombre de cualquiera en cualquier negocio, inflaba métricas
-- y forzaba verificaciones.
-- ------------------------------------------------------------

DROP POLICY IF EXISTS "checkins_insert" ON public.checkins;
DROP POLICY IF EXISTS "redemptions_insert" ON public.redemptions;

-- ------------------------------------------------------------
-- 3. reservations: el dueño del negocio solo puede cambiar el estado
--
-- La policy de UPDATE no tenía control de columnas: el dueño podía
-- reasignar una reserva a otro usuario y volver a canjearla.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.protect_reservation_columns()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  NEW.user_id      := OLD.user_id;
  NEW.campaign_id  := OLD.campaign_id;
  NEW.checkin_code := OLD.checkin_code;
  NEW.reserved_at  := OLD.reserved_at;
  -- Volver a 'confirmed' una reserva ya canjeada es la forma de canjearla dos veces.
  IF OLD.status IN ('completed', 'cancelled') AND NEW.status <> OLD.status THEN
    NEW.status := OLD.status;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_reservation_protect ON public.reservations;
CREATE TRIGGER on_reservation_protect
  BEFORE UPDATE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.protect_reservation_columns();

-- Reservar solo promos activas.
DROP POLICY IF EXISTS "reservations_insert" ON public.reservations;
CREATE POLICY "reservations_insert" ON public.reservations FOR INSERT
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.campaigns c JOIN public.businesses b ON b.id = c.business_id
      WHERE c.id = campaign_id AND c.status = 'active' AND b.status = 'active'
    )
  );

-- ------------------------------------------------------------
-- 4. Suscripciones: nadie se da el plan Pro gratis
--
-- subs_insert_own dejaba al dueño insertarse {plan: pro, status: active}.
-- Ahora las filas las escribe solo el webhook de Mercado Pago (service
-- role) o un admin.
-- ------------------------------------------------------------

DROP POLICY IF EXISTS "subs_insert_own" ON public.business_subscriptions;
DROP POLICY IF EXISTS "subs_admin_all" ON public.business_subscriptions;
CREATE POLICY "subs_admin_all" ON public.business_subscriptions FOR ALL
  USING (public.get_user_role() = 'admin') WITH CHECK (public.get_user_role() = 'admin');

CREATE INDEX IF NOT EXISTS idx_business_subs_business ON public.business_subscriptions(business_id, status);

-- ------------------------------------------------------------
-- 5. RPC que filtraban datos a anon
-- ------------------------------------------------------------

-- campaign_funnel: con anon get_user_role() es NULL y `NULL <> 'admin'`
-- es NULL → la guarda no cortaba.
CREATE OR REPLACE FUNCTION public.campaign_funnel(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_business uuid;
  v_views int; v_reservations int; v_checkins int; v_redemptions int;
  v_people int; v_plans int; v_orders int; v_revenue numeric;
BEGIN
  SELECT c.business_id INTO v_business FROM public.campaigns c WHERE c.id = p_campaign_id;
  IF auth.uid() IS NULL OR (
       NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = v_business AND b.owner_user_id = auth.uid())
       AND public.get_user_role() IS DISTINCT FROM 'admin') THEN
    RETURN jsonb_build_object('error', 'No es tu promo');
  END IF;

  SELECT count(*) INTO v_views FROM public.analytics_events e
  WHERE e.campaign_id = p_campaign_id AND e.event_type = 'campaign_view';

  SELECT count(*), COALESCE(sum(r.party_size), 0) INTO v_reservations, v_people
  FROM public.reservations r WHERE r.campaign_id = p_campaign_id AND r.status <> 'cancelled';

  SELECT count(*) INTO v_checkins FROM public.checkins k WHERE k.campaign_id = p_campaign_id;
  SELECT count(*) INTO v_redemptions FROM public.redemptions d WHERE d.campaign_id = p_campaign_id;
  SELECT count(*) INTO v_plans FROM public.social_plans sp WHERE sp.campaign_id = p_campaign_id;

  RETURN jsonb_build_object(
    'views', v_views,
    'plans_created', v_plans,
    'reservations', v_reservations,
    'people_reserved', v_people,
    'checkins', v_checkins,
    'redemptions', v_redemptions,
    'conversion_view_to_reservation',
      CASE WHEN v_views > 0 THEN round((v_reservations::numeric / v_views) * 100, 1) ELSE NULL END,
    'conversion_reservation_to_checkin',
      CASE WHEN v_reservations > 0 THEN round((v_checkins::numeric / v_reservations) * 100, 1) ELSE NULL END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_funnel(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.campaign_funnel(uuid) TO authenticated;

-- is_blocked_pair: revelaba quién bloqueó a quién.
DO $blk$
BEGIN
  REVOKE ALL ON FUNCTION public.is_blocked_pair(uuid, uuid) FROM public, anon;
  GRANT EXECUTE ON FUNCTION public.is_blocked_pair(uuid, uuid) TO authenticated;
EXCEPTION WHEN undefined_function THEN NULL;
END;
$blk$;

-- La sobrecarga vieja de redeem_reservation(text) salteaba el registro del
-- descuento y el cupo.
DROP FUNCTION IF EXISTS public.redeem_reservation(text);

-- ------------------------------------------------------------
-- 6. redeem_reservation sin carrera
--
-- Dos escaneos simultáneos del mismo QR daban doble check-in, doble
-- canje y doble sello. FOR UPDATE serializa sobre la reserva.
-- El resto de la función es la de la 014, sin cambios de comportamiento.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.redeem_reservation(p_code text, p_party_size int DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_res       public.reservations%ROWTYPE;
  v_business  public.businesses%ROWTYPE;
  v_card      public.loyalty_cards%ROWTYPE;
  v_stamp     public.loyalty_stamps%ROWTYPE;
  v_code      text;
  v_user_name text;
  v_party     int;
  v_offer     jsonb;
  v_tier      jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No autenticado');
  END IF;

  v_code := upper(trim(COALESCE(p_code, '')));
  IF v_code LIKE 'PINTO:%' THEN
    v_code := substr(v_code, 7);
  END IF;

  SELECT * INTO v_res FROM public.reservations r WHERE r.checkin_code = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Código inválido');
  END IF;

  SELECT b.* INTO v_business
  FROM public.campaigns c JOIN public.businesses b ON b.id = c.business_id
  WHERE c.id = v_res.campaign_id;

  IF NOT FOUND OR v_business.owner_user_id <> auth.uid() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Esta reserva no es de tu negocio');
  END IF;

  IF v_res.status = 'completed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Esta reserva ya fue validada');
  END IF;
  IF v_res.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Esta reserva está cancelada');
  END IF;

  v_party := GREATEST(1, LEAST(100, COALESCE(p_party_size, v_res.party_size, 1)));

  -- Bloquea la promo: el cupo total se cuenta y se incrementa sin carrera.
  PERFORM 1 FROM public.campaigns c WHERE c.id = v_res.campaign_id FOR UPDATE;

  v_offer := public.campaign_offer(v_res.campaign_id, v_party);
  v_tier  := v_offer -> 'tier';

  UPDATE public.reservations
  SET status = 'completed', party_size = v_party
  WHERE id = v_res.id;

  INSERT INTO public.checkins (campaign_id, user_id, business_id, reservation_id, method)
  VALUES (v_res.campaign_id, v_res.user_id, v_business.id, v_res.id, 'qr');

  IF (v_offer ->> 'ok')::boolean AND v_tier IS NOT NULL THEN
    INSERT INTO public.redemptions (
      campaign_id, user_id, business_id, status,
      party_size, discount_type, discount_value, discount_label)
    VALUES (
      v_res.campaign_id, v_res.user_id, v_business.id, 'completed',
      v_party, v_tier ->> 'discount_type', (v_tier ->> 'discount_value')::numeric,
      v_tier ->> 'label');

    UPDATE public.campaigns
    SET redemptions_count = redemptions_count + 1
    WHERE id = v_res.campaign_id;
  END IF;

  SELECT * INTO v_card FROM public.loyalty_cards lc
  WHERE lc.business_id = v_business.id AND lc.is_active
  ORDER BY lc.created_at LIMIT 1;

  IF FOUND THEN
    INSERT INTO public.loyalty_stamps (card_id, user_id, stamps_count)
    VALUES (v_card.id, v_res.user_id, 1)
    ON CONFLICT (card_id, user_id) DO UPDATE
      SET stamps_count = loyalty_stamps.stamps_count + 1
    RETURNING * INTO v_stamp;
  END IF;

  SELECT p.full_name INTO v_user_name FROM public.profiles p WHERE p.id = v_res.user_id;

  PERFORM public.enqueue_notification(
    v_res.user_id,
    'Check-in confirmado',
    'Validaste tu reserva en ' || v_business.name ||
      CASE WHEN (v_offer ->> 'ok')::boolean AND v_tier IS NOT NULL
           THEN ' con ' || (v_tier ->> 'label') ELSE '' END ||
      CASE WHEN v_stamp.id IS NOT NULL
           THEN '. Sellos: ' || v_stamp.stamps_count || '/' || v_card.stamps_required
           ELSE '' END,
    '/reservas',
    jsonb_build_object('type', 'checkin', 'reservationId', v_res.id)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'user_name', COALESCE(v_user_name, 'Usuario'),
    'party_size', v_party,
    'reservation_id', v_res.id,
    'offer', v_offer,
    'stamps', CASE WHEN v_stamp.id IS NULL THEN NULL ELSE jsonb_build_object(
      'stamp_id', v_stamp.id,
      'current', v_stamp.stamps_count,
      'required', v_card.stamps_required,
      'reward', v_card.reward,
      'ready', v_stamp.stamps_count >= v_card.stamps_required AND NOT v_stamp.redeemed
    ) END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_reservation(text, int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.redeem_reservation(text, int) TO authenticated;

-- ------------------------------------------------------------
-- 7. Negocios suspendidos: que se oculten de verdad
--
-- La suspensión por denuncias cambiaba el status pero el negocio y sus
-- promos seguían visibles: ninguna policy miraba businesses.status.
-- ------------------------------------------------------------

DROP POLICY IF EXISTS "businesses_select" ON public.businesses;
CREATE POLICY "businesses_select" ON public.businesses FOR SELECT
  USING (status = 'active' OR owner_user_id = auth.uid() OR public.get_user_role() = 'admin');

DROP POLICY IF EXISTS "campaigns_select" ON public.campaigns;
CREATE POLICY "campaigns_select" ON public.campaigns FOR SELECT
  USING (
    (status = 'active' AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.status = 'active'))
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
  );

-- Tres cuentas descartables ocultaban cualquier negocio. Ahora solo cuentan
-- denunciantes con cuenta de más de 7 días.
CREATE OR REPLACE FUNCTION public.suspend_reported_business()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_denunciantes int;
BEGIN
  IF NEW.target_type <> 'business' THEN RETURN NEW; END IF;

  SELECT count(DISTINCT r.reporter_id) INTO v_denunciantes
  FROM public.user_reports r
  JOIN auth.users u ON u.id = r.reporter_id
  WHERE r.target_type = 'business' AND r.target_id = NEW.target_id AND r.status = 'pending'
    AND u.created_at < now() - interval '7 days';

  IF v_denunciantes >= public.denuncias_para_ocultar() THEN
    UPDATE public.businesses
    SET status = 'suspended', updated_at = now()
    WHERE id = NEW.target_id AND status = 'active';

    IF FOUND THEN
      PERFORM public.enqueue_notification(
        (SELECT b.owner_user_id FROM public.businesses b WHERE b.id = NEW.target_id),
        'Tu negocio quedó oculto temporalmente',
        'Recibimos varias denuncias y lo pausamos mientras las revisamos. Escribinos si creés que es un error.',
        '/negocio',
        jsonb_build_object('type', 'business_suspended', 'businessId', NEW.target_id)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------
-- 8. Bandeja: el usuario solo puede marcar como leído
-- ------------------------------------------------------------

DROP POLICY IF EXISTS "notif_queue_update_own" ON public.notification_queue;
REVOKE UPDATE ON public.notification_queue FROM anon, authenticated;
GRANT UPDATE (read_at) ON public.notification_queue TO authenticated;
CREATE POLICY "notif_queue_update_own" ON public.notification_queue FOR UPDATE
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- ------------------------------------------------------------
-- 9. Perfiles: datos sensibles fuera del alcance de anon
--
-- profiles_select era `true` también para anon: año de nacimiento, género,
-- intereses. Un visitante sin cuenta ve nombre y avatar (para que un link
-- compartido muestre quién arma el plan); el resto, logueado.
-- ------------------------------------------------------------

REVOKE SELECT ON public.profiles FROM anon;
GRANT SELECT (id, full_name, avatar_url, role, is_verified, created_at) ON public.profiles TO anon;

-- ------------------------------------------------------------
-- 10. Índices que faltaban en columnas calientes
-- ------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_checkins_business_user ON public.checkins(business_id, user_id);
CREATE INDEX IF NOT EXISTS idx_checkins_campaign ON public.checkins(campaign_id);
CREATE INDEX IF NOT EXISTS idx_checkins_user ON public.checkins(user_id);
CREATE INDEX IF NOT EXISTS idx_checkins_reservation ON public.checkins(reservation_id);
CREATE INDEX IF NOT EXISTS idx_redemptions_campaign ON public.redemptions(campaign_id);
CREATE INDEX IF NOT EXISTS idx_redemptions_business ON public.redemptions(business_id);
CREATE INDEX IF NOT EXISTS idx_redemptions_user ON public.redemptions(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_user_created ON public.plan_chat_messages(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_user_reports_target ON public.user_reports(target_type, target_id, status);
CREATE INDEX IF NOT EXISTS idx_loyalty_cards_business ON public.loyalty_cards(business_id);
CREATE INDEX IF NOT EXISTS idx_plan_photos_user ON public.plan_photos(user_id);
CREATE INDEX IF NOT EXISTS idx_business_messages_thread ON public.business_messages(business_id, user_id, created_at);

-- Límite de abuso que faltaba: mensajes a negocios (push spam al dueño).
DO $rl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'enforce_rate_limit') THEN
    DROP TRIGGER IF EXISTS rate_limit_business_messages ON public.business_messages;
    CREATE TRIGGER rate_limit_business_messages
      BEFORE INSERT ON public.business_messages
      FOR EACH ROW EXECUTE FUNCTION public.enforce_rate_limit(
        'user_id', '30', '1 minute', 'Estás enviando mensajes muy rápido. Esperá un momento.');
  END IF;
END;
$rl$;

-- ============================================================
-- 11. PUSH WEB (VAPID) — reemplaza a FCM
--
-- Una suscripción de navegador no es un token: es un endpoint + dos
-- claves. El endpoint es secreto (solo lo conoce ese navegador), así que
-- sirve para identificar al dispositivo cuando el service worker rota la
-- suscripción sin sesión.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.web_push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  platform text NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios', 'desktop')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  failures int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_web_push_user ON public.web_push_subscriptions(user_id);

ALTER TABLE public.web_push_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "web_push_select_own" ON public.web_push_subscriptions;
CREATE POLICY "web_push_select_own" ON public.web_push_subscriptions FOR SELECT
  USING (user_id = auth.uid());
-- Altas y bajas solo por RPC (validan formato y reasignan el aparato).

CREATE OR REPLACE FUNCTION public.register_web_push(
  p_endpoint text, p_p256dh text, p_auth text, p_platform text DEFAULT 'android'
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' OR length(p_endpoint) > 1000 THEN
    RAISE EXCEPTION 'Suscripción inválida';
  END IF;
  IF p_p256dh IS NULL OR length(p_p256dh) NOT BETWEEN 80 AND 100
     OR p_auth IS NULL OR length(p_auth) NOT BETWEEN 16 AND 30 THEN
    RAISE EXCEPTION 'Claves de suscripción inválidas';
  END IF;

  INSERT INTO public.web_push_subscriptions (user_id, endpoint, p256dh, auth, platform)
  VALUES (auth.uid(), p_endpoint, p_p256dh, p_auth,
          CASE WHEN p_platform IN ('android', 'ios', 'desktop') THEN p_platform ELSE 'android' END)
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id = auth.uid(), p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
        platform = EXCLUDED.platform, last_seen_at = now(), failures = 0;

  -- Un usuario con 10 aparatos es raro; 50 es una fuga. Se quedan los 10 más recientes.
  DELETE FROM public.web_push_subscriptions w
  WHERE w.user_id = auth.uid()
    AND w.id NOT IN (SELECT id FROM public.web_push_subscriptions
                     WHERE user_id = auth.uid() ORDER BY last_seen_at DESC LIMIT 10);
END;
$$;

CREATE OR REPLACE FUNCTION public.unregister_web_push(p_endpoint text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM public.web_push_subscriptions WHERE endpoint = p_endpoint AND user_id = auth.uid();
$$;

-- La llama el service worker SIN sesión cuando el navegador rota la
-- suscripción. Conocer el endpoint viejo prueba que es el mismo aparato.
CREATE OR REPLACE FUNCTION public.rotate_web_push(
  p_old_endpoint text, p_endpoint text, p_p256dh text, p_auth text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' OR length(p_endpoint) > 1000
     OR length(COALESCE(p_p256dh, '')) NOT BETWEEN 80 AND 100
     OR length(COALESCE(p_auth, '')) NOT BETWEEN 16 AND 30 THEN
    RETURN;
  END IF;
  UPDATE public.web_push_subscriptions
  SET endpoint = p_endpoint, p256dh = p_p256dh, auth = p_auth, last_seen_at = now(), failures = 0
  WHERE endpoint = p_old_endpoint;
END;
$$;

REVOKE ALL ON FUNCTION public.register_web_push(text, text, text, text) FROM public, anon;
REVOKE ALL ON FUNCTION public.unregister_web_push(text) FROM public, anon;
REVOKE ALL ON FUNCTION public.rotate_web_push(text, text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.register_web_push(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unregister_web_push(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_web_push(text, text, text, text) TO anon, authenticated;

-- ------------------------------------------------------------
-- 12. send-push reclama filas en vez de leerlas
--
-- Varias invocaciones concurrentes (una por transacción + el barrido)
-- leían las mismas filas 'pending' y mandaban el push dos veces.
-- ------------------------------------------------------------

ALTER TABLE public.notification_queue DROP CONSTRAINT IF EXISTS notification_queue_status_check;
ALTER TABLE public.notification_queue
  ADD CONSTRAINT notification_queue_status_check
  CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped'));

CREATE OR REPLACE FUNCTION public.claim_notifications(p_limit int DEFAULT 100)
RETURNS SETOF public.notification_queue
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.notification_queue q
  SET status = 'sending'
  WHERE q.id IN (
    SELECT id FROM public.notification_queue
    WHERE status = 'pending'
       -- Si una invocación murió a mitad de camino, la fila vuelve sola.
       OR (status = 'sending' AND created_at < now() - interval '2 minutes' AND sent_at IS NULL)
    ORDER BY created_at
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING q.*;
$$;
REVOKE ALL ON FUNCTION public.claim_notifications(int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notifications(int) TO service_role;

-- No leídos por usuario, para el globito del ícono que viaja en cada push.
CREATE OR REPLACE FUNCTION public.unread_counts(p_users uuid[])
RETURNS TABLE (user_id uuid, unread int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.user_id, count(*)::int
  FROM public.notification_queue q
  WHERE q.user_id = ANY(p_users) AND q.read_at IS NULL
  GROUP BY q.user_id;
$$;
REVOKE ALL ON FUNCTION public.unread_counts(uuid[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unread_counts(uuid[]) TO service_role;
