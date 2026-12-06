-- ============================================================
-- PINTÓ — 030: Pintó Plus como club de beneficios
--
-- Hasta acá Plus era una insignia. Ahora es lo que hace que convenga pagarlo:
--
--   1. BENEFICIO PLUS en cada local: el negocio ofrece algo fijo para Plus
--      ("postre de regalo", "10% extra") y dice cuánto vale más o menos. El
--      cliente muestra su tarjeta Plus (QR) o el negocio lo aplica desde una
--      reserva o un pedido. Uno por persona, por local, por día.
--   2. PROMOS ANTES QUE NADIE: una promo con cupo se abre para Plus
--      `plus_early_minutes` (120) antes que para el resto, y a los Plus que
--      siguen al local les llega el aviso.
--   3. SELLOS DOBLES en las tarjetas de fidelidad.
--   4. PRIORIDAD: las reservas y pedidos de un Plus quedan marcados
--      (business_requests.is_plus) y el aviso al negocio lo dice.
--   5. CUÁNTO AHORRASTE: my_plus_summary() suma lo que valen los beneficios
--      usados y estima lo ahorrado en promos.
--   6. LANZAMIENTO: Plus se vende recién cuando hay `plus_min_businesses`
--      (10) locales visibles con beneficio. Antes, la gente se anota en una
--      lista y le avisamos cuando arranca. Una vez lanzado, queda lanzado.
--
-- Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Configuración
-- ------------------------------------------------------------

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS plus_min_businesses int NOT NULL DEFAULT 10 CHECK (plus_min_businesses >= 0),
  ADD COLUMN IF NOT EXISTS plus_early_minutes int NOT NULL DEFAULT 120 CHECK (plus_early_minutes BETWEEN 0 AND 1440),
  ADD COLUMN IF NOT EXISTS plus_trial_days int NOT NULL DEFAULT 7 CHECK (plus_trial_days BETWEEN 0 AND 60),
  ADD COLUMN IF NOT EXISTS plus_launched_at timestamptz;

-- ------------------------------------------------------------
-- 2. El beneficio de cada local
-- ------------------------------------------------------------

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS plus_perk text,
  -- Cuánto vale el beneficio, aproximado: con esto se le muestra al cliente
  -- cuánto ahorró y al negocio cuánto dio.
  ADD COLUMN IF NOT EXISTS plus_perk_value numeric(12,2);

ALTER TABLE public.businesses DROP CONSTRAINT IF EXISTS businesses_plus_perk_check;
ALTER TABLE public.businesses ADD CONSTRAINT businesses_plus_perk_check CHECK (
  (plus_perk IS NULL AND plus_perk_value IS NULL)
  OR (plus_perk IS NOT NULL AND plus_perk_value IS NOT NULL
      AND char_length(trim(plus_perk)) BETWEEN 3 AND 80
      AND plus_perk_value > 0 AND plus_perk_value <= 1000000)
);

-- Lista de espera hasta el lanzamiento.
CREATE TABLE IF NOT EXISTS public.plus_waitlist (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.plus_waitlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plus_waitlist FROM anon, authenticated;

/** ¿Está vendiéndose Plus? Y lo que la pantalla de Plus necesita mostrar. */
CREATE OR REPLACE FUNCTION public.plus_program()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'launched', s.plus_launched_at IS NOT NULL,
    'businesses_with_perk', (SELECT count(*) FROM public.businesses b
                             WHERE b.plus_perk IS NOT NULL AND public.business_is_public(b.id)),
    'min_businesses', s.plus_min_businesses,
    'early_minutes', s.plus_early_minutes,
    'trial_days', s.plus_trial_days,
    'price', s.plus_price,
    'on_waitlist', auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.plus_waitlist w WHERE w.user_id = auth.uid()),
    'is_plus', auth.uid() IS NOT NULL AND public.user_has_plus(auth.uid())
  )
  FROM public.platform_settings s;
$$;

REVOKE ALL ON FUNCTION public.plus_program() FROM public;
GRANT EXECUTE ON FUNCTION public.plus_program() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.join_plus_waitlist()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Iniciá sesión para continuar'; END IF;
  INSERT INTO public.plus_waitlist (user_id) VALUES (auth.uid()) ON CONFLICT DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.join_plus_waitlist() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.join_plus_waitlist() TO authenticated;

/**
 * Lanza Plus cuando se llega al mínimo de locales con beneficio, y avisa a
 * la lista de espera. Se llama desde el trigger de businesses y desde el
 * cron (un negocio que vuelve a pagar también cuenta).
 */
CREATE OR REPLACE FUNCTION public.check_plus_launch()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  s public.platform_settings;
  n int;
BEGIN
  SELECT * INTO s FROM public.platform_settings FOR UPDATE;
  IF s.plus_launched_at IS NOT NULL THEN RETURN false; END IF;

  SELECT count(*) INTO n FROM public.businesses b
  WHERE b.plus_perk IS NOT NULL AND public.business_is_public(b.id);
  IF n < s.plus_min_businesses THEN RETURN false; END IF;

  UPDATE public.platform_settings SET plus_launched_at = now(), updated_at = now();

  INSERT INTO public.notification_queue (user_id, title, body, route, data)
  SELECT w.user_id,
         '⭐ ¡Llegó Pintó Plus!',
         'Ya hay ' || n || ' locales con beneficios para Plus.'
           || CASE WHEN s.plus_trial_days > 0 THEN ' Probalo ' || s.plus_trial_days || ' días gratis.' ELSE '' END,
         '/plus',
         jsonb_build_object('type', 'plus_launch')
  FROM public.plus_waitlist w;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.check_plus_launch() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.on_business_plus_perk()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.plus_perk IS NOT NULL THEN
    PERFORM public.check_plus_launch();
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS on_business_plus_perk ON public.businesses;
CREATE TRIGGER on_business_plus_perk
  AFTER INSERT OR UPDATE OF plus_perk ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.on_business_plus_perk();

-- ------------------------------------------------------------
-- 3. Tarjeta Plus y uso del beneficio
-- ------------------------------------------------------------

-- Código de la tarjeta Plus. Aparte de profiles a propósito: profiles se lee
-- público y con el código cualquiera podría usar el beneficio de otro.
CREATE TABLE IF NOT EXISTS public.plus_cards (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.plus_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plus_cards FROM anon, authenticated;

/** El código de mi tarjeta Plus (lo crea la primera vez). NULL si no soy Plus. */
CREATE OR REPLACE FUNCTION public.my_plus_card()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_code text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_plus(auth.uid()) THEN RETURN NULL; END IF;
  SELECT code INTO v_code FROM public.plus_cards WHERE user_id = auth.uid();
  IF v_code IS NULL THEN
    LOOP
      v_code := (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (floor(random() * 32) + 1)::int, 1), '')
                 FROM generate_series(1, 8));
      BEGIN
        INSERT INTO public.plus_cards (user_id, code) VALUES (auth.uid(), v_code);
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- Otro código igual (o la fila ya existe por una llamada en paralelo).
        SELECT code INTO v_code FROM public.plus_cards WHERE user_id = auth.uid();
        EXIT WHEN v_code IS NOT NULL;
      END;
    END LOOP;
  END IF;
  RETURN jsonb_build_object(
    'code', v_code,
    'qr', 'PLUS:' || v_code,
    'until', (SELECT max(s.current_period_end) FROM public.user_subscriptions s
              WHERE s.user_id = auth.uid() AND s.status IN ('active', 'cancelled', 'paused'))
  );
END;
$$;
REVOKE ALL ON FUNCTION public.my_plus_card() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_plus_card() TO authenticated;

CREATE TABLE IF NOT EXISTS public.plus_perk_uses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  perk text NOT NULL,
  value numeric(12,2) NOT NULL DEFAULT 0,
  source text NOT NULL CHECK (source IN ('card', 'reservation', 'request')),
  -- Día en el huso del negocio: uno por persona, por local, por día.
  used_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, user_id, used_on)
);
CREATE INDEX IF NOT EXISTS idx_plus_uses_user ON public.plus_perk_uses(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plus_uses_business ON public.plus_perk_uses(business_id, created_at DESC);

ALTER TABLE public.plus_perk_uses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "plus_uses_select" ON public.plus_perk_uses;
CREATE POLICY "plus_uses_select" ON public.plus_perk_uses FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
  );
REVOKE INSERT, UPDATE, DELETE ON public.plus_perk_uses FROM anon, authenticated;

/** Suma sellos en la tarjeta activa del negocio. Plus suma el doble. */
CREATE OR REPLACE FUNCTION public.add_loyalty_stamps(p_business_id uuid, p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_card public.loyalty_cards%ROWTYPE;
  v_stamp public.loyalty_stamps%ROWTYPE;
  v_n int := CASE WHEN public.user_has_plus(p_user_id) THEN 2 ELSE 1 END;
BEGIN
  SELECT * INTO v_card FROM public.loyalty_cards lc
  WHERE lc.business_id = p_business_id AND lc.is_active
  ORDER BY lc.created_at LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO public.loyalty_stamps (card_id, user_id, stamps_count)
  VALUES (v_card.id, p_user_id, v_n)
  ON CONFLICT (card_id, user_id) DO UPDATE
    SET stamps_count = loyalty_stamps.stamps_count + v_n
  RETURNING * INTO v_stamp;

  RETURN jsonb_build_object(
    'stamp_id', v_stamp.id,
    'current', v_stamp.stamps_count,
    'required', v_card.stamps_required,
    'reward', v_card.reward,
    'added', v_n,
    'ready', v_stamp.stamps_count >= v_card.stamps_required AND NOT v_stamp.redeemed
  );
END;
$$;
REVOKE ALL ON FUNCTION public.add_loyalty_stamps(uuid, uuid) FROM public, anon, authenticated;

/**
 * El negocio aplica el beneficio Plus. Una de tres formas:
 *   p_code:           el QR de la tarjeta Plus ("PLUS:XXXXXXXX" o el código)
 *   p_reservation_id: una reserva de promo que ya validó hoy
 *   p_request_id:     una reserva de mesa o pedido que ya marcó entregado hoy
 */
CREATE OR REPLACE FUNCTION public.redeem_plus_perk(
  p_code text DEFAULT NULL, p_reservation_id uuid DEFAULT NULL, p_request_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_user uuid;
  v_source text;
  v_code text;
  v_day date;
  v_name text;
  v_avatar text;
  v_stamps jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'No autenticado'); END IF;
  SELECT * INTO v_biz FROM public.businesses WHERE owner_user_id = auth.uid() LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'No tenés un negocio'); END IF;
  IF v_biz.plus_perk IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Todavía no cargaste tu beneficio Plus (Ajustes del negocio)');
  END IF;

  IF p_code IS NOT NULL THEN
    v_code := upper(trim(p_code));
    IF v_code LIKE 'PLUS:%' THEN v_code := substr(v_code, 6); END IF;
    SELECT user_id INTO v_user FROM public.plus_cards WHERE code = v_code;
    v_source := 'card';
    IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Esa tarjeta Plus no existe'); END IF;
  ELSIF p_reservation_id IS NOT NULL THEN
    SELECT r.user_id INTO v_user FROM public.reservations r
    JOIN public.campaigns c ON c.id = r.campaign_id
    JOIN public.checkins ch ON ch.reservation_id = r.id
    WHERE r.id = p_reservation_id AND c.business_id = v_biz.id AND r.status = 'completed'
      AND ch.checked_in_at > now() - interval '12 hours'
    LIMIT 1;
    v_source := 'reservation';
    IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Esa reserva no se validó hoy en tu negocio'); END IF;
  ELSIF p_request_id IS NOT NULL THEN
    SELECT q.user_id INTO v_user FROM public.business_requests q
    WHERE q.id = p_request_id AND q.business_id = v_biz.id AND q.status = 'completed'
      AND q.completed_at > now() - interval '12 hours';
    v_source := 'request';
    IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Ese pedido no se entregó hoy en tu negocio'); END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'Falta el código de la tarjeta');
  END IF;

  IF v_user = auth.uid() THEN RETURN jsonb_build_object('ok', false, 'error', 'No podés usar el beneficio en tu propio negocio'); END IF;
  IF NOT public.user_has_plus(v_user) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Este cliente no tiene Plus activo');
  END IF;

  v_day := (now() AT TIME ZONE COALESCE(v_biz.timezone, 'America/Argentina/Catamarca'))::date;
  SELECT COALESCE(NULLIF(p.full_name, ''), 'Cliente'), p.avatar_url INTO v_name, v_avatar
  FROM public.profiles p WHERE p.id = v_user;

  BEGIN
    INSERT INTO public.plus_perk_uses (business_id, user_id, perk, value, source, used_on)
    VALUES (v_biz.id, v_user, v_biz.plus_perk, v_biz.plus_perk_value, v_source, v_day);
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', v_name || ' ya usó su beneficio Plus hoy');
  END;

  -- La tarjeta Plus sola también es una visita: suma sellos, salvo que hoy
  -- ya los haya sumado por una reserva validada.
  IF v_source = 'card' AND NOT EXISTS (
    SELECT 1 FROM public.checkins ch WHERE ch.business_id = v_biz.id AND ch.user_id = v_user
      AND (ch.checked_in_at AT TIME ZONE COALESCE(v_biz.timezone, 'America/Argentina/Catamarca'))::date = v_day
  ) THEN
    v_stamps := public.add_loyalty_stamps(v_biz.id, v_user);
  END IF;

  INSERT INTO public.notification_queue (user_id, title, body, route, data)
  VALUES (v_user, '⭐ Usaste tu beneficio Plus',
          v_biz.name || ': ' || v_biz.plus_perk || '. Ahorraste ' || public.fmt_money(v_biz.plus_perk_value) || ' aprox.',
          '/plus', jsonb_build_object('type', 'plus_perk', 'businessId', v_biz.id));

  RETURN jsonb_build_object('ok', true, 'user_name', v_name, 'avatar_url', v_avatar,
                            'perk', v_biz.plus_perk, 'value', v_biz.plus_perk_value, 'stamps', v_stamps);
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_plus_perk(text, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.redeem_plus_perk(text, uuid, uuid) TO authenticated;

-- ------------------------------------------------------------
-- 4. Validar una reserva de promo: sellos dobles para Plus, y avisarle al
--    negocio que el cliente es Plus. El resto es la de la 021.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.redeem_reservation(p_code text, p_party_size int DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_res       public.reservations%ROWTYPE;
  v_business  public.businesses%ROWTYPE;
  v_stamps    jsonb;
  v_code      text;
  v_user_name text;
  v_party     int;
  v_offer     jsonb;
  v_tier      jsonb;
  v_plus      boolean;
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

  v_stamps := public.add_loyalty_stamps(v_business.id, v_res.user_id);
  v_plus := public.user_has_plus(v_res.user_id);

  SELECT p.full_name INTO v_user_name FROM public.profiles p WHERE p.id = v_res.user_id;

  PERFORM public.enqueue_notification(
    v_res.user_id,
    'Check-in confirmado',
    'Validaste tu reserva en ' || v_business.name ||
      CASE WHEN (v_offer ->> 'ok')::boolean AND v_tier IS NOT NULL
           THEN ' con ' || (v_tier ->> 'label') ELSE '' END ||
      CASE WHEN v_stamps IS NOT NULL
           THEN '. Sellos: ' || (v_stamps ->> 'current') || '/' || (v_stamps ->> 'required')
                || CASE WHEN (v_stamps ->> 'added')::int > 1 THEN ' (dobles por Plus ⭐)' ELSE '' END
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
    'stamps', v_stamps,
    -- Para que la pantalla de check-in ofrezca "Aplicar beneficio Plus".
    'plus', CASE WHEN v_plus AND v_business.plus_perk IS NOT NULL THEN jsonb_build_object(
      'perk', v_business.plus_perk,
      'value', v_business.plus_perk_value,
      'used_today', EXISTS (SELECT 1 FROM public.plus_perk_uses u
                            WHERE u.business_id = v_business.id AND u.user_id = v_res.user_id
                              AND u.used_on = (now() AT TIME ZONE COALESCE(v_business.timezone, 'America/Argentina/Catamarca'))::date)
    ) WHEN v_plus THEN jsonb_build_object('perk', NULL) END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_reservation(text, int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.redeem_reservation(text, int) TO authenticated;

-- ------------------------------------------------------------
-- 5. Promos con cupo: Plus antes que nadie
-- ------------------------------------------------------------

ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS public_at timestamptz;

CREATE OR REPLACE FUNCTION public.set_campaign_public_at()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  s public.platform_settings;
BEGIN
  SELECT * INTO s FROM public.platform_settings;

  -- Nadie se arma una promo "solo para Plus para siempre": la ventaja tiene tope.
  IF NEW.public_at IS NOT NULL AND NEW.public_at > now() + make_interval(mins => s.plus_early_minutes) THEN
    NEW.public_at := now() + make_interval(mins => s.plus_early_minutes);
  END IF;

  -- La primera vez que una promo con cupo queda activa (y Plus ya se vende).
  -- Pausarla y reactivarla no reinicia la ventaja: public_at ya tiene fecha.
  IF NEW.status = 'active'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'active')
     AND NEW.public_at IS NULL
     AND (NEW.max_redemptions_total IS NOT NULL OR NEW.max_capacity IS NOT NULL)
     AND s.plus_launched_at IS NOT NULL
     AND s.plus_early_minutes > 0 THEN
    NEW.public_at := now() + make_interval(mins => s.plus_early_minutes);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_campaign_public_at ON public.campaigns;
CREATE TRIGGER on_campaign_public_at
  BEFORE INSERT OR UPDATE OF status, public_at ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public.set_campaign_public_at();

/** A los Plus que siguen al local: "tenés 2 h antes que nadie". */
CREATE OR REPLACE FUNCTION public.notify_plus_early_campaign()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
BEGIN
  IF NEW.public_at IS NULL OR NEW.public_at <= now()
     OR (TG_OP = 'UPDATE' AND OLD.public_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_biz FROM public.businesses WHERE id = NEW.business_id;

  INSERT INTO public.notification_queue (user_id, title, body, route, data)
  SELECT f.user_id,
         '⭐ ' || v_biz.name || ': promo nueva, antes que nadie',
         NEW.title || '. Con Plus podés reservarla ya; para el resto abre '
           || public.fmt_local(NEW.public_at, COALESCE(v_biz.timezone, 'America/Argentina/Catamarca')) || '.',
         '/campana?id=' || NEW.id,
         jsonb_build_object('type', 'plus_early', 'campaignId', NEW.id)
  FROM public.business_follows f
  WHERE f.business_id = NEW.business_id AND f.notify
    AND f.user_id <> v_biz.owner_user_id
    AND public.user_has_plus(f.user_id)
  LIMIT 5000;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS on_campaign_plus_early ON public.campaigns;
CREATE TRIGGER on_campaign_plus_early
  AFTER INSERT OR UPDATE OF public_at ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public.notify_plus_early_campaign();

-- Reservar: promo activa, y si todavía no abrió para todos, solo Plus.
DROP POLICY IF EXISTS "reservations_insert" ON public.reservations;
CREATE POLICY "reservations_insert" ON public.reservations FOR INSERT
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.campaigns c JOIN public.businesses b ON b.id = c.business_id
      WHERE c.id = campaign_id AND c.status = 'active' AND b.status = 'active'
        AND (c.public_at IS NULL OR c.public_at <= now() OR public.user_has_plus(auth.uid()))
    )
  );

-- ------------------------------------------------------------
-- 6. Reservas y pedidos de un Plus: marcados y con aviso propio
-- ------------------------------------------------------------

ALTER TABLE public.business_requests ADD COLUMN IF NOT EXISTS is_plus boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.set_request_is_plus()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  NEW.is_plus := public.user_has_plus(NEW.user_id);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_request_is_plus ON public.business_requests;
CREATE TRIGGER on_request_is_plus
  BEFORE INSERT ON public.business_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_request_is_plus();

-- El aviso al negocio lo arma create_business_request (028); acá solo se le
-- agrega la estrella cuando quien pide es Plus.
CREATE OR REPLACE FUNCTION public.mark_plus_request_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.data ->> 'type' = 'business_request'
     AND EXISTS (SELECT 1 FROM public.business_requests q
                 WHERE q.id = (NEW.data ->> 'requestId')::uuid AND q.is_plus AND q.status = 'pending'
                   AND NEW.user_id = (SELECT b.owner_user_id FROM public.businesses b WHERE b.id = q.business_id)) THEN
    NEW.title := '⭐ Cliente Plus · ' || NEW.title;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_notification_plus_request ON public.notification_queue;
CREATE TRIGGER on_notification_plus_request
  BEFORE INSERT ON public.notification_queue
  FOR EACH ROW WHEN (NEW.data ->> 'type' = 'business_request')
  EXECUTE FUNCTION public.mark_plus_request_notification();

-- ------------------------------------------------------------
-- 7. Cuánto ahorré (cliente) y qué me trajo Plus (negocio)
-- ------------------------------------------------------------

/** Ahorro estimado de una promo canjeada. */
CREATE OR REPLACE FUNCTION public.redemption_savings(p_type text, p_value numeric, p_party int, p_avg numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT round(CASE
    WHEN p_type = 'fixed' THEN COALESCE(p_value, 0)
    WHEN p_type = 'percent' THEN COALESCE(p_avg, 0) * GREATEST(COALESCE(p_party, 1), 1) * COALESCE(p_value, 0) / 100
    WHEN p_type IN ('free_item', 'two_for_one') THEN COALESCE(p_avg, 0) * 0.5
    ELSE 0
  END);
$$;

CREATE OR REPLACE FUNCTION public.my_plus_summary()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'America/Argentina/Catamarca') AT TIME ZONE 'America/Argentina/Catamarca';
  v_since timestamptz;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT min(created_at) INTO v_since FROM public.user_subscriptions
  WHERE user_id = v_uid AND status <> 'pending';

  RETURN jsonb_build_object(
    'is_plus', public.user_has_plus(v_uid),
    'since', v_since,
    'month_perk_savings', (SELECT COALESCE(sum(value), 0) FROM public.plus_perk_uses WHERE user_id = v_uid AND created_at >= v_month),
    'month_perk_uses', (SELECT count(*) FROM public.plus_perk_uses WHERE user_id = v_uid AND created_at >= v_month),
    'month_promo_savings', (SELECT COALESCE(sum(public.redemption_savings(r.discount_type, r.discount_value, r.party_size, b.avg_ticket)), 0)
                            FROM public.redemptions r JOIN public.businesses b ON b.id = r.business_id
                            WHERE r.user_id = v_uid AND r.redeemed_at >= v_month),
    'total_perk_savings', (SELECT COALESCE(sum(value), 0) FROM public.plus_perk_uses WHERE user_id = v_uid),
    'recent', COALESCE((SELECT jsonb_agg(x ORDER BY x.created_at DESC) FROM (
                SELECT u.created_at, u.perk, u.value, b.name AS business_name, b.id AS business_id
                FROM public.plus_perk_uses u JOIN public.businesses b ON b.id = u.business_id
                WHERE u.user_id = v_uid ORDER BY u.created_at DESC LIMIT 10) x), '[]'::jsonb),
    'price', (SELECT plus_price FROM public.platform_settings)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.my_plus_summary() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_plus_summary() TO authenticated;

/** Locales con beneficio Plus, para la pantalla de Plus y el mapa. */
CREATE OR REPLACE FUNCTION public.plus_businesses(p_limit int DEFAULT 100)
RETURNS TABLE (id uuid, name text, slug text, logo_url text, plus_perk text, plus_perk_value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT b.id, b.name, b.slug, b.logo_url, b.plus_perk, b.plus_perk_value
  FROM public.businesses b
  WHERE b.plus_perk IS NOT NULL AND public.business_is_public(b.id)
  ORDER BY b.followers_count DESC NULLS LAST, b.name
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
$$;
REVOKE ALL ON FUNCTION public.plus_businesses(int) FROM public;
GRANT EXECUTE ON FUNCTION public.plus_businesses(int) TO anon, authenticated;

/** Para "Lo que Pintó te trajo": los clientes Plus del período. */
CREATE OR REPLACE FUNCTION public.business_plus_report(p_business_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_user_id = auth.uid())
     AND public.get_user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'No es tu negocio';
  END IF;
  RETURN jsonb_build_object(
    'plus_people', (SELECT count(DISTINCT x.user_id) FROM (
        SELECT u.user_id FROM public.plus_perk_uses u
        WHERE u.business_id = p_business_id AND u.created_at >= p_from AND u.created_at < p_to
        UNION
        SELECT q.user_id FROM public.business_requests q
        WHERE q.business_id = p_business_id AND q.is_plus AND q.status = 'completed'
          AND q.completed_at >= p_from AND q.completed_at < p_to) x),
    'perk_uses', (SELECT count(*) FROM public.plus_perk_uses u
                  WHERE u.business_id = p_business_id AND u.created_at >= p_from AND u.created_at < p_to),
    'perk_value', (SELECT COALESCE(sum(u.value), 0) FROM public.plus_perk_uses u
                   WHERE u.business_id = p_business_id AND u.created_at >= p_from AND u.created_at < p_to),
    'plus_requests', (SELECT count(*) FROM public.business_requests q
                      WHERE q.business_id = p_business_id AND q.is_plus
                        AND q.created_at >= p_from AND q.created_at < p_to),
    'plus_followers', (SELECT count(*) FROM public.business_follows f
                       WHERE f.business_id = p_business_id AND public.user_has_plus(f.user_id))
  );
END;
$$;
REVOKE ALL ON FUNCTION public.business_plus_report(uuid, timestamptz, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_plus_report(uuid, timestamptz, timestamptz) TO authenticated;

-- ------------------------------------------------------------
-- 8. El cron también revisa el lanzamiento (un local que vuelve a estar
--    visible cuenta sin tocar su beneficio). Es la de la 028 + una línea.
-- ------------------------------------------------------------

DO $cron$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.resync_verifications()'::regprocedure);
  IF position('check_plus_launch' IN v_def) = 0 THEN
    v_def := replace(v_def, 'PERFORM public.warn_expiring_listings();',
                     'PERFORM public.warn_expiring_listings();' || chr(10) || '  PERFORM public.check_plus_launch();');
    IF position('check_plus_launch' IN v_def) = 0 THEN
      RAISE NOTICE 'resync_verifications() no tiene warn_expiring_listings: no se agregó check_plus_launch';
    ELSE
      EXECUTE v_def;
    END IF;
  END IF;
END;
$cron$;

-- Realtime: el negocio ve el uso del beneficio al instante en su pantalla.
DO $rt$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'plus_perk_uses') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.plus_perk_uses;
  END IF;
END;
$rt$;
