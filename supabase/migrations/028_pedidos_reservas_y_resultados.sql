-- ============================================================
-- PINTÓ — 028: pedidos y reservas sin pago, y "lo que Pintó te trajo"
--
-- Los negocios no cobran por la app (027), pero sí reciben gente por ella:
--   - RESERVAS de mesa: día, hora y cuántos. El negocio confirma o no.
--   - PEDIDOS para retirar: de la carta, con precios de la base. Se paga
--     en el local al retirar.
-- Las dos cosas viven en public.business_requests y se manejan solo por
-- funciones (nada de insert/update directo desde la app).
--
-- Y para que el negocio vea por qué paga la mensualidad:
--   - business_value_report(): cuánta gente le trajo Pintó en un período
--     (reservas, pedidos, canjes de promos, check-ins), cuántos son nuevos,
--     seguidores, chats, vistas, y lo que le cuesta cada cliente.
--   - El día 1 de cada mes, un aviso al dueño: "En noviembre Pintó te trajo
--     37 clientes".
--
-- Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Lo que el negocio decide recibir
-- ------------------------------------------------------------

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS accepts_bookings boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accepts_pickup boolean NOT NULL DEFAULT true,
  -- Ticket promedio que declara el negocio: con esto se estima la plata que
  -- le dejaron los clientes que trajo Pintó. NULL = no lo cargó.
  ADD COLUMN IF NOT EXISTS avg_ticket numeric(12,2) CHECK (avg_ticket IS NULL OR avg_ticket >= 0);

-- ------------------------------------------------------------
-- 2. Pedidos y reservas
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.business_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('booking', 'pickup')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'ready', 'completed', 'no_show', 'cancelled')),
  -- Código corto para decir en el mostrador ("vengo a retirar el K7Q2").
  code text NOT NULL,
  party_size int CHECK (party_size IS NULL OR party_size BETWEEN 1 AND 30),
  -- Reserva: para cuándo. Pedido: para cuándo lo quiere (NULL = cuanto antes).
  for_at timestamptz,
  -- Pedido: copia de lo pedido con el precio de ese momento.
  -- [{product_id, name, price, qty, line_total}]
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  total numeric(12,2) NOT NULL DEFAULT 0,
  notes text CHECK (notes IS NULL OR char_length(notes) <= 300),
  -- Lo que contesta el negocio al confirmar o rechazar ("no hay mesa a esa hora").
  reply text CHECK (reply IS NULL OR char_length(reply) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  completed_at timestamptz,
  CHECK (kind <> 'booking' OR (for_at IS NOT NULL AND party_size IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_breq_business ON public.business_requests(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_breq_business_open ON public.business_requests(business_id, status)
  WHERE status IN ('pending', 'accepted', 'ready');
CREATE INDEX IF NOT EXISTS idx_breq_user ON public.business_requests(user_id, created_at DESC);

ALTER TABLE public.business_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "breq_select" ON public.business_requests;
CREATE POLICY "breq_select" ON public.business_requests FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
  );
REVOKE INSERT, UPDATE, DELETE ON public.business_requests FROM anon, authenticated;

-- Fecha y hora en el huso del negocio, para los avisos.
CREATE OR REPLACE FUNCTION public.fmt_local(p_at timestamptz, p_tz text)
RETURNS text LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN (p_at AT TIME ZONE p_tz)::date = (now() AT TIME ZONE p_tz)::date
      THEN 'hoy ' || to_char(p_at AT TIME ZONE p_tz, 'HH24:MI')
    WHEN (p_at AT TIME ZONE p_tz)::date = (now() AT TIME ZONE p_tz)::date + 1
      THEN 'mañana ' || to_char(p_at AT TIME ZONE p_tz, 'HH24:MI')
    ELSE to_char(p_at AT TIME ZONE p_tz, 'DD/MM HH24:MI')
  END;
$$;

CREATE OR REPLACE FUNCTION public.fmt_money(p numeric)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT '$' || replace(trim(to_char(round(p), 'FM999G999G990')), ',', '.') $$;

/**
 * Pedir o reservar. Precios desde la base, nunca desde el cliente.
 * p_items: [{product_id, qty}] (solo pedidos).
 * Devuelve {id, code}.
 */
CREATE OR REPLACE FUNCTION public.create_business_request(
  p_business_id uuid, p_kind text, p_for_at timestamptz DEFAULT NULL,
  p_party_size int DEFAULT NULL, p_items jsonb DEFAULT '[]'::jsonb, p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_biz public.businesses;
  v_name text;
  v_items jsonb := '[]'::jsonb;
  v_total numeric := 0;
  v_count int := 0;
  v_units int := 0;
  v_code text;
  v_id uuid;
  r record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Iniciá sesión para continuar'; END IF;
  IF p_kind NOT IN ('booking', 'pickup') THEN RAISE EXCEPTION 'Tipo inválido'; END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id;
  IF NOT FOUND OR NOT public.business_is_public(p_business_id) THEN
    RAISE EXCEPTION 'Este negocio no está recibiendo pedidos ni reservas';
  END IF;
  IF v_biz.owner_user_id = v_uid THEN RAISE EXCEPTION 'No podés pedirle a tu propio negocio'; END IF;
  IF p_kind = 'booking' AND NOT v_biz.accepts_bookings THEN RAISE EXCEPTION 'Este negocio no toma reservas por Pintó'; END IF;
  IF p_kind = 'pickup' AND NOT v_biz.accepts_pickup THEN RAISE EXCEPTION 'Este negocio no toma pedidos por Pintó'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub
             WHERE (ub.blocker_id = v_uid AND ub.blocked_id = v_biz.owner_user_id)
                OR (ub.blocker_id = v_biz.owner_user_id AND ub.blocked_id = v_uid)) THEN
    RAISE EXCEPTION 'No podés pedirle a este negocio';
  END IF;

  -- Límites contra el abuso: un bot que llena la bandeja de un negocio.
  IF (SELECT count(*) FROM public.business_requests
      WHERE user_id = v_uid AND business_id = p_business_id AND status IN ('pending', 'accepted', 'ready')) >= 3 THEN
    RAISE EXCEPTION 'Ya tenés 3 pedidos o reservas abiertos en este lugar';
  END IF;
  IF (SELECT count(*) FROM public.business_requests
      WHERE user_id = v_uid AND created_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'Hiciste muchos pedidos seguidos. Probá en un rato.';
  END IF;

  IF p_kind = 'booking' THEN
    IF p_for_at IS NULL OR p_for_at < now() - interval '5 minutes' OR p_for_at > now() + interval '60 days' THEN
      RAISE EXCEPTION 'Elegí una fecha y hora de los próximos 60 días';
    END IF;
    IF p_party_size IS NULL OR p_party_size NOT BETWEEN 1 AND 30 THEN
      RAISE EXCEPTION 'Elegí para cuántas personas (de 1 a 30)';
    END IF;
  ELSE
    IF p_for_at IS NOT NULL AND (p_for_at < now() - interval '5 minutes' OR p_for_at > now() + interval '7 days') THEN
      RAISE EXCEPTION 'El pedido puede ser para los próximos 7 días';
    END IF;
    IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'Elegí al menos un producto';
    END IF;
    IF jsonb_array_length(p_items) > 30 THEN RAISE EXCEPTION 'Máximo 30 productos distintos'; END IF;

    FOR r IN
      SELECT pr.id, pr.name, pr.price, x.qty
      FROM (SELECT (e->>'product_id')::uuid AS product_id, (e->>'qty')::int AS qty
            FROM jsonb_array_elements(p_items) e) x
      JOIN public.products pr ON pr.id = x.product_id
      WHERE pr.business_id = p_business_id AND pr.is_available
    LOOP
      IF r.qty IS NULL OR r.qty NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Cantidad inválida para %', r.name; END IF;
      v_items := v_items || jsonb_build_object('product_id', r.id, 'name', r.name, 'price', r.price,
                                               'qty', r.qty, 'line_total', r.price * r.qty);
      v_total := v_total + r.price * r.qty;
      v_count := v_count + 1;
      v_units := v_units + r.qty;
    END LOOP;
    IF v_count <> jsonb_array_length(p_items) THEN
      RAISE EXCEPTION 'Algún producto ya no está disponible. Actualizá la carta y probá de nuevo.';
    END IF;
  END IF;

  v_code := (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (floor(random() * 32) + 1)::int, 1), '')
             FROM generate_series(1, 4));

  INSERT INTO public.business_requests (business_id, user_id, kind, code, party_size, for_at, items, total, notes)
  VALUES (p_business_id, v_uid, p_kind, v_code,
          CASE WHEN p_kind = 'booking' THEN p_party_size END,
          p_for_at, v_items, v_total, NULLIF(left(trim(COALESCE(p_notes, '')), 300), ''))
  RETURNING id INTO v_id;

  SELECT COALESCE(NULLIF(split_part(full_name, ' ', 1), ''), 'Alguien') INTO v_name FROM public.profiles WHERE id = v_uid;

  INSERT INTO public.notification_queue (user_id, title, body, route, data)
  VALUES (
    v_biz.owner_user_id,
    CASE WHEN p_kind = 'booking'
      THEN '📅 Nueva reserva por Pintó · ' || p_party_size || CASE WHEN p_party_size = 1 THEN ' persona' ELSE ' personas' END
      ELSE '🛍️ Nuevo pedido por Pintó' END,
    CASE WHEN p_kind = 'booking'
      THEN v_name || ' quiere venir ' || public.fmt_local(p_for_at, v_biz.timezone) || '. Tocá para confirmar.'
      ELSE v_name || ' · ' || v_units || CASE WHEN v_units = 1 THEN ' producto' ELSE ' productos' END
           || ' · ' || public.fmt_money(v_total) || ' (paga al retirar)' END,
    '/negocio/pedidos',
    jsonb_build_object('type', 'business_request', 'requestId', v_id, 'businessId', p_business_id)
  );

  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END;
$$;
REVOKE ALL ON FUNCTION public.create_business_request(uuid, text, timestamptz, int, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_business_request(uuid, text, timestamptz, int, jsonb, text) TO authenticated;

/**
 * Cambiar el estado.
 *   Negocio: pending → accepted | rejected; accepted → ready (pedidos) |
 *            completed | no_show; ready → completed | no_show.
 *   Cliente: pending | accepted → cancelled.
 */
CREATE OR REPLACE FUNCTION public.update_business_request(p_id uuid, p_status text, p_reply text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.business_requests;
  v_biz public.businesses;
  v_es_dueno boolean;
  v_ok boolean;
  v_name text;
BEGIN
  SELECT * INTO v_req FROM public.business_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe'; END IF;
  SELECT * INTO v_biz FROM public.businesses WHERE id = v_req.business_id;
  v_es_dueno := v_biz.owner_user_id = v_uid;

  IF v_es_dueno THEN
    v_ok := (v_req.status = 'pending' AND p_status IN ('accepted', 'rejected'))
         OR (v_req.status = 'accepted' AND (p_status IN ('completed', 'no_show') OR (p_status = 'ready' AND v_req.kind = 'pickup')))
         OR (v_req.status = 'ready' AND p_status IN ('completed', 'no_show'));
  ELSIF v_req.user_id = v_uid THEN
    v_ok := v_req.status IN ('pending', 'accepted') AND p_status = 'cancelled';
  ELSE
    RAISE EXCEPTION 'No es tuyo';
  END IF;
  IF NOT v_ok THEN RAISE EXCEPTION 'No se puede pasar de % a %', v_req.status, p_status; END IF;

  UPDATE public.business_requests SET
    status = p_status,
    reply = CASE WHEN v_es_dueno AND p_reply IS NOT NULL THEN NULLIF(left(trim(p_reply), 200), '') ELSE reply END,
    decided_at = CASE WHEN p_status IN ('accepted', 'rejected') THEN now() ELSE decided_at END,
    completed_at = CASE WHEN p_status IN ('completed', 'no_show') THEN now() ELSE completed_at END,
    updated_at = now()
  WHERE id = p_id;

  IF v_es_dueno AND p_status IN ('accepted', 'rejected', 'ready') THEN
    INSERT INTO public.notification_queue (user_id, title, body, route, data)
    VALUES (
      v_req.user_id,
      CASE
        WHEN p_status = 'accepted' AND v_req.kind = 'booking' THEN '✅ ' || v_biz.name || ' confirmó tu reserva'
        WHEN p_status = 'accepted' THEN '✅ ' || v_biz.name || ' recibió tu pedido'
        WHEN p_status = 'ready' THEN '🛍️ ¡Tu pedido está listo!'
        WHEN v_req.kind = 'booking' THEN v_biz.name || ' no puede recibirte en ese horario'
        ELSE v_biz.name || ' no puede tomar tu pedido'
      END,
      CASE
        WHEN p_reply IS NOT NULL AND trim(p_reply) <> '' THEN left(trim(p_reply), 200)
        WHEN p_status = 'accepted' AND v_req.kind = 'booking'
          THEN 'Te esperan ' || public.fmt_local(v_req.for_at, v_biz.timezone) || '. Código ' || v_req.code || '.'
        WHEN p_status = 'accepted' THEN 'Te avisamos cuando esté listo. Código ' || v_req.code || '.'
        WHEN p_status = 'ready' THEN 'Pasá a retirarlo por ' || v_biz.name || ' · código ' || v_req.code || '. Pagás al retirar.'
        ELSE 'Probá con otro horario o escribiles.'
      END,
      '/pedidos',
      jsonb_build_object('type', 'business_request', 'requestId', v_req.id, 'businessId', v_req.business_id)
    );
  ELSIF NOT v_es_dueno THEN
    SELECT COALESCE(NULLIF(split_part(full_name, ' ', 1), ''), 'Un cliente') INTO v_name FROM public.profiles WHERE id = v_uid;
    INSERT INTO public.notification_queue (user_id, title, body, route, data)
    VALUES (v_biz.owner_user_id,
            CASE WHEN v_req.kind = 'booking' THEN 'Se canceló una reserva' ELSE 'Se canceló un pedido' END,
            v_name || ' canceló (código ' || v_req.code || ').',
            '/negocio/pedidos',
            jsonb_build_object('type', 'business_request', 'requestId', v_req.id, 'businessId', v_req.business_id));
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.update_business_request(uuid, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_business_request(uuid, text, text) TO authenticated;

-- Lo que quedó sin respuesta del negocio se cierra solo: una reserva
-- pendiente cuya hora ya pasó hace 2 h, o un pedido pendiente de hace 1 día.
-- Así la bandeja del negocio no acumula basura y el cliente no queda colgado.
CREATE OR REPLACE FUNCTION public.expire_business_requests()
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  WITH x AS (
    UPDATE public.business_requests SET status = 'cancelled', updated_at = now()
    WHERE status = 'pending'
      AND ((kind = 'booking' AND for_at < now() - interval '2 hours')
        OR (kind = 'pickup' AND created_at < now() - interval '1 day'))
    RETURNING 1
  ) SELECT count(*)::int FROM x;
$$;
REVOKE ALL ON FUNCTION public.expire_business_requests() FROM public, anon, authenticated;

-- El historial con el negocio ahora incluye pedidos y reservas.
CREATE OR REPLACE FUNCTION public.has_history_with_business(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.business_messages m WHERE m.business_id = p_business_id AND m.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.reservations r JOIN public.campaigns c ON c.id = r.campaign_id
               WHERE c.business_id = p_business_id AND r.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.checkins ch WHERE ch.business_id = p_business_id AND ch.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.business_requests q WHERE q.business_id = p_business_id AND q.user_id = auth.uid())
  );
$$;
GRANT EXECUTE ON FUNCTION public.has_history_with_business(uuid) TO authenticated;

-- ------------------------------------------------------------
-- 3. Visitas al perfil del negocio
-- ------------------------------------------------------------

/**
 * Una visita a la página del negocio. La puede registrar cualquiera, con o
 * sin sesión (por eso es una función y no un insert). Con sesión cuenta una
 * por persona y por día.
 */
CREATE OR REPLACE FUNCTION public.log_business_view(p_business_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses WHERE id = p_business_id) THEN RETURN; END IF;
  IF auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.analytics_events
    WHERE event_type = 'business_view' AND business_id = p_business_id AND user_id = auth.uid()
      AND created_at > date_trunc('day', now())
  ) THEN RETURN; END IF;
  -- El dueño mirando su propia página no es una visita.
  IF EXISTS (SELECT 1 FROM public.businesses WHERE id = p_business_id AND owner_user_id = auth.uid()) THEN RETURN; END IF;
  INSERT INTO public.analytics_events (event_type, user_id, business_id)
  VALUES ('business_view', auth.uid(), p_business_id);
END;
$$;
REVOKE ALL ON FUNCTION public.log_business_view(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.log_business_view(uuid) TO anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_analytics_business_type
  ON public.analytics_events(business_id, event_type, created_at);

-- ------------------------------------------------------------
-- 4. "Lo que Pintó te trajo"
-- ------------------------------------------------------------

/** Sin chequeo de permisos: la usan el informe público y el resumen mensual. */
CREATE OR REPLACE FUNCTION public._business_value_report(p_business_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_plan public.pricing_plans;
  v jsonb;
  v_people int;
  v_new int;
  v_guests int;
  v_checkins int;
  v_pickup_rev numeric;
  v_est numeric;
BEGIN
  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id;
  v_plan := public.business_plan(p_business_id);

  -- Todas las personas que vinieron por Pintó en el período, con la fecha
  -- de su primera vez con el negocio (para separar nuevos de los que vuelven).
  WITH visitas AS (
    SELECT q.user_id, COALESCE(q.completed_at, q.created_at) AS at FROM public.business_requests q
      WHERE q.business_id = p_business_id AND q.status = 'completed'
    UNION ALL
    SELECT c.user_id, c.checked_in_at FROM public.checkins c WHERE c.business_id = p_business_id
    UNION ALL
    SELECT r.user_id, r.redeemed_at FROM public.redemptions r WHERE r.business_id = p_business_id
  ), periodo AS (
    SELECT DISTINCT user_id FROM visitas WHERE at >= p_from AND at < p_to
  )
  SELECT count(*),
         count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM visitas v2 WHERE v2.user_id = p.user_id AND v2.at < p_from))
  INTO v_people, v_new
  FROM periodo p;

  SELECT COALESCE(sum(party_size), 0) INTO v_guests FROM public.business_requests
  WHERE business_id = p_business_id AND kind = 'booking' AND status = 'completed'
    AND completed_at >= p_from AND completed_at < p_to;
  SELECT count(*) INTO v_checkins FROM public.checkins
  WHERE business_id = p_business_id AND checked_in_at >= p_from AND checked_in_at < p_to;
  SELECT COALESCE(sum(total), 0) INTO v_pickup_rev FROM public.business_requests
  WHERE business_id = p_business_id AND kind = 'pickup' AND status = 'completed'
    AND completed_at >= p_from AND completed_at < p_to;

  v_est := v_pickup_rev + CASE WHEN v_biz.avg_ticket IS NULL THEN 0 ELSE (v_guests + v_checkins) * v_biz.avg_ticket END;

  SELECT jsonb_build_object(
    'from', p_from, 'to', p_to,
    'people', v_people,
    'new_people', v_new,
    'returning_people', v_people - v_new,
    'bookings', (SELECT count(*) FROM public.business_requests WHERE business_id = p_business_id AND kind = 'booking'
                 AND created_at >= p_from AND created_at < p_to),
    'bookings_completed', (SELECT count(*) FROM public.business_requests WHERE business_id = p_business_id AND kind = 'booking'
                           AND status = 'completed' AND completed_at >= p_from AND completed_at < p_to),
    'booking_guests', v_guests,
    'no_shows', (SELECT count(*) FROM public.business_requests WHERE business_id = p_business_id
                 AND status = 'no_show' AND completed_at >= p_from AND completed_at < p_to),
    'pickups', (SELECT count(*) FROM public.business_requests WHERE business_id = p_business_id AND kind = 'pickup'
                AND created_at >= p_from AND created_at < p_to),
    'pickups_completed', (SELECT count(*) FROM public.business_requests WHERE business_id = p_business_id AND kind = 'pickup'
                          AND status = 'completed' AND completed_at >= p_from AND completed_at < p_to),
    'pickup_revenue', v_pickup_rev,
    'promo_reservations', (SELECT count(*) FROM public.reservations r JOIN public.campaigns c ON c.id = r.campaign_id
                           WHERE c.business_id = p_business_id AND r.reserved_at >= p_from AND r.reserved_at < p_to),
    'checkins', v_checkins,
    'redemptions', (SELECT count(*) FROM public.redemptions WHERE business_id = p_business_id
                    AND redeemed_at >= p_from AND redeemed_at < p_to),
    'new_followers', (SELECT count(*) FROM public.business_follows WHERE business_id = p_business_id
                      AND created_at >= p_from AND created_at < p_to),
    'followers', v_biz.followers_count,
    'chats', (SELECT count(DISTINCT user_id) FROM public.business_messages WHERE business_id = p_business_id
              AND sender_role = 'user' AND created_at >= p_from AND created_at < p_to),
    'profile_views', (SELECT count(*) FROM public.analytics_events WHERE business_id = p_business_id
                      AND event_type = 'business_view' AND created_at >= p_from AND created_at < p_to),
    'promo_views', (SELECT count(*) FROM public.analytics_events WHERE business_id = p_business_id
                    AND event_type = 'campaign_view' AND created_at >= p_from AND created_at < p_to),
    'story_views', (SELECT count(*) FROM public.story_views sv JOIN public.business_posts bp ON bp.id = sv.post_id
                    WHERE bp.business_id = p_business_id AND sv.created_at >= p_from AND sv.created_at < p_to),
    'avg_ticket', v_biz.avg_ticket,
    'estimated_revenue', CASE WHEN v_biz.avg_ticket IS NULL AND v_pickup_rev = 0 THEN NULL ELSE v_est END,
    'plan_name', v_plan.name,
    'plan_price', v_plan.price_monthly,
    'cost_per_person', CASE WHEN v_people > 0 AND v_plan.price_monthly > 0
                            THEN round(v_plan.price_monthly / v_people) END
  ) INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public._business_value_report(uuid, timestamptz, timestamptz) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.business_value_report(p_business_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses WHERE id = p_business_id AND owner_user_id = auth.uid())
     AND public.get_user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'No es tu negocio';
  END IF;
  IF p_to <= p_from OR p_to - p_from > interval '400 days' THEN RAISE EXCEPTION 'Rango inválido'; END IF;
  RETURN public._business_value_report(p_business_id, p_from, p_to);
END;
$$;
REVOKE ALL ON FUNCTION public.business_value_report(uuid, timestamptz, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_value_report(uuid, timestamptz, timestamptz) TO authenticated;

/** Día 1 de cada mes: "En noviembre Pintó te trajo N clientes". */
CREATE OR REPLACE FUNCTION public.send_monthly_business_reports()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  b record;
  v jsonb;
  v_from timestamptz;
  v_to timestamptz;
  v_mes text;
  n int := 0;
  v_people int;
BEGIN
  FOR b IN SELECT id, owner_user_id, timezone FROM public.businesses WHERE status = 'active' LOOP
    v_to := date_trunc('month', now() AT TIME ZONE b.timezone) AT TIME ZONE b.timezone;
    v_from := (date_trunc('month', now() AT TIME ZONE b.timezone) - interval '1 month') AT TIME ZONE b.timezone;
    v_mes := (ARRAY['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'])
             [extract(month FROM v_from AT TIME ZONE b.timezone)::int];
    v := public._business_value_report(b.id, v_from, v_to);
    v_people := (v->>'people')::int;

    INSERT INTO public.notification_queue (user_id, title, body, route, data)
    VALUES (
      b.owner_user_id,
      CASE WHEN v_people > 0
        THEN '📈 En ' || v_mes || ' Pintó te trajo ' || v_people || CASE WHEN v_people = 1 THEN ' cliente' ELSE ' clientes' END
        ELSE '📊 Tu resumen de ' || v_mes END,
      CASE WHEN v_people > 0
        THEN (v->>'new_people') || ' vinieron por primera vez. ' || (v->>'profile_views') || ' personas vieron tu perfil. Mirá el detalle.'
        WHEN (v->>'profile_views')::int > 0
          THEN (v->>'profile_views') || ' personas vieron tu perfil. Una promo nueva o una historia es lo que hace que vengan.'
        ELSE 'Una promo nueva o una historia es lo que más gente trae. Activá las reservas para que te escriban directo.' END,
      '/negocio/resultados',
      jsonb_build_object('type', 'monthly_report', 'businessId', b.id)
    );
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.send_monthly_business_reports() FROM public, anon, authenticated;

-- ------------------------------------------------------------
-- 5. Crons y realtime
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.resync_verifications()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT id FROM public.businesses WHERE is_verified LOOP
    PERFORM public.sync_business_verified(r.id); n := n + 1;
  END LOOP;
  FOR r IN SELECT id FROM public.profiles WHERE is_verified LOOP
    PERFORM public.sync_user_verified(r.id); n := n + 1;
  END LOOP;
  PERFORM public.warn_expiring_listings();
  PERFORM public.expire_business_requests();
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.resync_verifications() FROM public, anon, authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monthly-business-reports') THEN
      PERFORM cron.unschedule('monthly-business-reports');
    END IF;
    -- 12:00 UTC = 9:00 en Argentina, el día 1.
    PERFORM cron.schedule('monthly-business-reports', '0 12 1 * *', 'select public.send_monthly_business_reports();');
  END IF;
END;
$cron$;

DO $rt$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'business_requests') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.business_requests;
  END IF;
END;
$rt$;
