-- ============================================================
-- PINTÓ — 023: arreglos del lado negocio
-- Ejecutar DESPUÉS de 021_seguridad_y_push_web.sql. Es idempotente: se
-- puede correr más de una vez sin romper nada.
--
--   1. Un dueño, un negocio (índice único + guarda en el insert).
--   2. Bandeja de mensajes del negocio en una sola consulta.
--   3. "Confirmar asistencia" atómico: estado + ingreso en una transacción.
--   4. Alta y edición de promos con sus escalones en una sola llamada.
--   5. Resumen de finanzas sumado en la base (no en el teléfono).
-- ============================================================

-- ============================================================
-- PREFLIGHT
-- ============================================================

DO $preflight$
DECLARE faltan text[] := '{}';
BEGIN
  IF to_regclass('public.business_messages') IS NULL THEN
    faltan := faltan || 'tabla public.business_messages (005_business_messages.sql)';
  END IF;
  IF to_regclass('public.business_transactions') IS NULL THEN
    faltan := faltan || 'tabla public.business_transactions (004_business_finance.sql)';
  END IF;
  IF to_regclass('public.campaign_tiers') IS NULL THEN
    faltan := faltan || 'tabla public.campaign_tiers (014_ofertas_comerciales.sql)';
  END IF;
  IF array_length(faltan, 1) > 0 THEN
    RAISE EXCEPTION E'Faltan migraciones previas:\n  - %', array_to_string(faltan, E'\n  - ');
  END IF;
END;
$preflight$;

-- ============================================================
-- 1. UN DUEÑO, UN NEGOCIO
--
-- /negocio/nuevo invalidaba ['my_business'] pero el panel leía
-- ['business','me',uid]: después de crear el negocio el panel seguía
-- ofreciendo "Crear mi negocio", el dueño lo creaba otra vez y quedaba con
-- dos. Con dos filas, cada `.maybeSingle()` de la app fallaba y todas las
-- pantallas del negocio se rompían juntas.
--
-- Si ya hay duplicados NO se borra nada: son negocios con promos, reservas
-- y plata registrada. Se avisa con un NOTICE para resolverlos a mano y el
-- índice se crea en la próxima corrida, cuando ya no haya. Mientras tanto
-- la guarda del trigger impide que aparezcan duplicados nuevos.
-- ============================================================

DO $unico$
DECLARE
  v_dups text;
BEGIN
  SELECT string_agg(
           format('owner %s → %s', d.owner_user_id, d.ids),
           E'\n  ')
    INTO v_dups
  FROM (
    SELECT b.owner_user_id,
           string_agg(b.id::text || ' (' || b.status || ', ' || b.created_at::date || ')',
                      ', ' ORDER BY b.created_at) AS ids
    FROM public.businesses b
    GROUP BY b.owner_user_id
    HAVING count(*) > 1
  ) d;

  IF v_dups IS NOT NULL THEN
    RAISE NOTICE E'Hay dueños con más de un negocio. No se creó el índice único; '
                 'resolvelos a mano (conservar el más viejo activo) y volvé a correr esta migración:\n  %',
                 v_dups;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS businesses_owner_unique
      ON public.businesses(owner_user_id);
  END IF;
END;
$unico$;

-- Guarda explícita: da un mensaje entendible en vez de un 23505 crudo, y
-- protege aunque el índice todavía no exista por duplicados viejos.
-- SECURITY DEFINER para ver también los negocios que RLS le oculta al
-- usuario (ninguno hoy, pero no depende de eso).
CREATE OR REPLACE FUNCTION public.prevent_second_business()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.owner_user_id = NEW.owner_user_id AND b.id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'Ya tenés un negocio creado. Entrá a "Mi negocio" para gestionarlo.'
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_second_business() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS on_business_one_per_owner ON public.businesses;
CREATE TRIGGER on_business_one_per_owner
  BEFORE INSERT OR UPDATE OF owner_user_id ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.prevent_second_business();

-- ============================================================
-- 2. BANDEJA DEL NEGOCIO
--
-- La pantalla bajaba TODO el historial de mensajes cada 10 s y contaba
-- los no leídos con un filter() por conversación (O(n²) en el teléfono).
-- Ahora la base devuelve una fila por conversación.
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_biz_messages_thread
  ON public.business_messages(business_id, user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.business_inbox(p_business_id uuid)
RETURNS TABLE (
  user_id          uuid,
  full_name        text,
  avatar_url       text,
  last_message     text,
  last_sender_role text,
  last_at          timestamptz,
  unread           int
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.id = p_business_id AND b.owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Este negocio no es tuyo' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH ult AS (
    SELECT DISTINCT ON (m.user_id)
           m.user_id, m.message, m.sender_role, m.created_at
    FROM public.business_messages m
    WHERE m.business_id = p_business_id
    ORDER BY m.user_id, m.created_at DESC
  ),
  pend AS (
    SELECT m.user_id, count(*)::int AS n
    FROM public.business_messages m
    WHERE m.business_id = p_business_id
      AND m.sender_role = 'user'
      AND NOT m.is_read
    GROUP BY m.user_id
  )
  SELECT l.user_id, p.full_name, p.avatar_url,
         l.message, l.sender_role, l.created_at,
         COALESCE(u.n, 0)
  FROM ult l
  LEFT JOIN public.profiles p ON p.id = l.user_id
  LEFT JOIN pend u ON u.user_id = l.user_id
  ORDER BY l.created_at DESC
  LIMIT 200;
END;
$$;

REVOKE ALL ON FUNCTION public.business_inbox(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_inbox(uuid) TO authenticated;

-- Marca como leídos los mensajes del cliente en una conversación. Devuelve
-- cuántos cambió; si no había ninguno no escribe nada.
CREATE OR REPLACE FUNCTION public.business_mark_read(p_business_id uuid, p_user_id uuid)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_n int;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.id = p_business_id AND b.owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Este negocio no es tuyo' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.business_messages m
  SET is_read = true
  WHERE m.business_id = p_business_id
    AND m.user_id = p_user_id
    AND m.sender_role = 'user'
    AND NOT m.is_read;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.business_mark_read(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_mark_read(uuid, uuid) TO authenticated;

-- ============================================================
-- 3. CONFIRMAR ASISTENCIA
--
-- El cliente hacía dos escrituras sueltas (UPDATE de la reserva + INSERT
-- del ingreso) sin mirar errores y sin bloquear el botón: dos toques
-- rápidos registraban el ingreso dos veces. Acá la reserva se bloquea, se
-- cambia solo si sigue 'confirmed' y el ingreso entra en la misma
-- transacción.
-- ============================================================

CREATE OR REPLACE FUNCTION public.confirm_reservation_attendance(
  p_reservation_id    uuid,
  p_amount_per_person numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_res      public.reservations%ROWTYPE;
  v_business uuid;
  v_title    text;
  v_amount   numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No autenticado');
  END IF;
  IF p_amount_per_person IS NOT NULL AND (p_amount_per_person < 0 OR p_amount_per_person > 100000000) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'El importe no es válido');
  END IF;

  SELECT r.* INTO v_res FROM public.reservations r
  WHERE r.id = p_reservation_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'La reserva no existe');
  END IF;

  SELECT c.business_id, c.title INTO v_business, v_title
  FROM public.campaigns c
  JOIN public.businesses b ON b.id = c.business_id
  WHERE c.id = v_res.campaign_id AND b.owner_user_id = auth.uid();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Esta reserva no es de tu negocio');
  END IF;

  IF v_res.status <> 'confirmed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Esta reserva ya fue procesada');
  END IF;

  UPDATE public.reservations SET status = 'completed' WHERE id = v_res.id;

  v_amount := COALESCE(p_amount_per_person, 0) * GREATEST(1, COALESCE(v_res.party_size, 1));
  IF v_amount > 0 THEN
    INSERT INTO public.business_transactions (business_id, campaign_id, type, amount, description, category)
    VALUES (v_business, v_res.campaign_id, 'income', v_amount,
            '💰 ' || COALESCE(v_title, 'Promo') || ' (x' || COALESCE(v_res.party_size, 1) || ')',
            'promo');
  END IF;

  RETURN jsonb_build_object('ok', true, 'amount', v_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_reservation_attendance(uuid, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.confirm_reservation_attendance(uuid, numeric) TO authenticated;

-- ============================================================
-- 4. PROMOS CON SUS ESCALONES, EN UNA SOLA LLAMADA
--
-- La campaña se insertaba y después, aparte, los escalones. Si el segundo
-- paso fallaba (tope del plan, dos escalones con la misma cantidad de
-- gente) quedaba publicada una promo SIN beneficio.
--
-- Estas dos funciones son SECURITY INVOKER a propósito: corren con los
-- permisos del dueño, así RLS y los triggers de cupo (enforce_campaign_quota,
-- enforce_tier_quota) se aplican igual que antes. Como DEFINER, esos
-- triggers ven current_user = postgres y se saltean. La atomicidad la da
-- que todo pasa dentro de una sola llamada.
-- ============================================================

-- El % de descuento no puede pasar de 100. NOT VALID: no revisa filas
-- viejas (no queremos que la migración falle por datos ya cargados), sí
-- todas las nuevas.
DO $ck$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campaign_tiers_percent_ck') THEN
    ALTER TABLE public.campaign_tiers ADD CONSTRAINT campaign_tiers_percent_ck
      CHECK (discount_type <> 'percent' OR discount_value IS NULL OR discount_value <= 100) NOT VALID;
  END IF;
END;
$ck$;

-- Valida la escalera antes de tocar nada. Devuelve el mínimo de personas.
CREATE OR REPLACE FUNCTION public.validate_campaign_tiers(p_tiers jsonb)
RETURNS int
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  t       jsonb;
  v_min   int;
  v_seen  int[] := '{}';
  v_n     int;
  v_type  text;
  v_val   numeric;
BEGIN
  IF p_tiers IS NULL OR jsonb_typeof(p_tiers) <> 'array' OR jsonb_array_length(p_tiers) = 0 THEN
    RAISE EXCEPTION 'La promo necesita al menos un escalón de beneficio' USING ERRCODE = 'check_violation';
  END IF;

  FOR t IN SELECT * FROM jsonb_array_elements(p_tiers) LOOP
    v_n    := NULLIF(t ->> 'min_people', '')::int;
    v_type := COALESCE(t ->> 'discount_type', 'percent');
    v_val  := NULLIF(t ->> 'discount_value', '')::numeric;

    IF v_n IS NULL OR v_n < 1 THEN
      RAISE EXCEPTION 'Cada escalón necesita una cantidad de personas (1 o más)' USING ERRCODE = 'check_violation';
    END IF;
    IF v_n = ANY (v_seen) THEN
      RAISE EXCEPTION 'Hay dos escalones para % personas', v_n USING ERRCODE = 'check_violation';
    END IF;
    IF v_type IN ('percent', 'fixed') AND (v_val IS NULL OR v_val <= 0) THEN
      RAISE EXCEPTION 'Falta el valor del descuento del escalón de % personas', v_n USING ERRCODE = 'check_violation';
    END IF;
    IF v_type = 'percent' AND v_val > 100 THEN
      RAISE EXCEPTION 'Un descuento no puede ser de más del 100%%' USING ERRCODE = 'check_violation';
    END IF;

    v_seen := v_seen || v_n;
    v_min  := LEAST(COALESCE(v_min, v_n), v_n);
  END LOOP;

  RETURN v_min;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_campaign_tiers(jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.validate_campaign_tiers(jsonb) TO authenticated;

-- jsonb → int[] de días. [] o null = todos los días (NULL en la columna).
CREATE OR REPLACE FUNCTION public.jsonb_weekdays(p jsonb)
RETURNS int[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) = 0
      OR jsonb_array_length(p) >= 7 THEN NULL
    ELSE ARRAY(SELECT DISTINCT x::int FROM jsonb_array_elements_text(p) x ORDER BY 1)
  END;
$$;

REVOKE ALL ON FUNCTION public.jsonb_weekdays(jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.jsonb_weekdays(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.insert_campaign_tiers(p_campaign_id uuid, p_tiers jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  t jsonb;
BEGIN
  -- De a una fila: así enforce_tier_quota ve las anteriores y corta en la
  -- que se pasa del plan, con su mensaje.
  FOR t IN SELECT * FROM jsonb_array_elements(p_tiers) LOOP
    INSERT INTO public.campaign_tiers (campaign_id, min_people, discount_type, discount_value)
    VALUES (
      p_campaign_id,
      (t ->> 'min_people')::int,
      COALESCE(t ->> 'discount_type', 'percent'),
      CASE WHEN COALESCE(t ->> 'discount_type', 'percent') IN ('percent', 'fixed')
           THEN NULLIF(t ->> 'discount_value', '')::numeric ELSE NULL END
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_campaign_tiers(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.insert_campaign_tiers(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_campaign_with_tiers(p_campaign jsonb, p_tiers jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_business uuid;
  v_min      int;
  v_id       uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_business := NULLIF(p_campaign ->> 'business_id', '')::uuid;
  IF v_business IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.id = v_business AND b.owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Este negocio no es tuyo' USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_min := public.validate_campaign_tiers(p_tiers);

  INSERT INTO public.campaigns (
    business_id, title, short_description, full_description, type,
    starts_at, ends_at, max_capacity, min_group_size, price_text,
    is_free, requires_reservation, status,
    valid_weekdays, valid_from_time, valid_until_time,
    max_redemptions_total, terms
  ) VALUES (
    v_business,
    trim(p_campaign ->> 'title'),
    COALESCE(p_campaign ->> 'short_description', ''),
    NULLIF(p_campaign ->> 'full_description', ''),
    COALESCE(NULLIF(p_campaign ->> 'type', ''), 'promo'),
    (p_campaign ->> 'starts_at')::timestamptz,
    (p_campaign ->> 'ends_at')::timestamptz,
    NULLIF(p_campaign ->> 'max_capacity', '')::int,
    -- El escalón más chico define el mínimo del grupo: si discrepan, la
    -- ficha muestra una cosa y el check-in valida otra.
    CASE WHEN v_min > 1 THEN v_min ELSE NULL END,
    NULLIF(p_campaign ->> 'price_text', ''),
    COALESCE((p_campaign ->> 'is_free')::boolean, false),
    COALESCE((p_campaign ->> 'requires_reservation')::boolean, false),
    'active',
    public.jsonb_weekdays(p_campaign -> 'valid_weekdays'),
    NULLIF(p_campaign ->> 'valid_from_time', '')::time,
    NULLIF(p_campaign ->> 'valid_until_time', '')::time,
    NULLIF(p_campaign ->> 'max_redemptions_total', '')::int,
    NULLIF(p_campaign ->> 'terms', '')
  )
  RETURNING id INTO v_id;

  PERFORM public.insert_campaign_tiers(v_id, p_tiers);
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_campaign_with_tiers(jsonb, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_campaign_with_tiers(jsonb, jsonb) TO authenticated;

-- Edición: reemplaza los escalones y, si viene p_campaign, también los
-- datos y condiciones de la promo. Todo o nada.
CREATE OR REPLACE FUNCTION public.update_campaign_tiers(
  p_campaign_id uuid,
  p_tiers       jsonb,
  p_campaign    jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_min int;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.campaigns c
    JOIN public.businesses b ON b.id = c.business_id
    WHERE c.id = p_campaign_id AND b.owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Esta promo no es de tu negocio' USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_min := public.validate_campaign_tiers(p_tiers);

  IF p_campaign IS NOT NULL THEN
    UPDATE public.campaigns SET
      title                 = trim(p_campaign ->> 'title'),
      short_description     = COALESCE(p_campaign ->> 'short_description', ''),
      full_description      = NULLIF(p_campaign ->> 'full_description', ''),
      type                  = COALESCE(NULLIF(p_campaign ->> 'type', ''), 'promo'),
      starts_at             = (p_campaign ->> 'starts_at')::timestamptz,
      ends_at               = (p_campaign ->> 'ends_at')::timestamptz,
      max_capacity          = NULLIF(p_campaign ->> 'max_capacity', '')::int,
      price_text            = NULLIF(p_campaign ->> 'price_text', ''),
      is_free               = COALESCE((p_campaign ->> 'is_free')::boolean, false),
      requires_reservation  = COALESCE((p_campaign ->> 'requires_reservation')::boolean, false),
      valid_weekdays        = public.jsonb_weekdays(p_campaign -> 'valid_weekdays'),
      valid_from_time       = NULLIF(p_campaign ->> 'valid_from_time', '')::time,
      valid_until_time      = NULLIF(p_campaign ->> 'valid_until_time', '')::time,
      max_redemptions_total = NULLIF(p_campaign ->> 'max_redemptions_total', '')::int,
      terms                 = NULLIF(p_campaign ->> 'terms', ''),
      min_group_size        = CASE WHEN v_min > 1 THEN v_min ELSE NULL END,
      updated_at            = now()
    WHERE id = p_campaign_id;
  ELSE
    UPDATE public.campaigns
    SET min_group_size = CASE WHEN v_min > 1 THEN v_min ELSE NULL END,
        updated_at = now()
    WHERE id = p_campaign_id;
  END IF;

  -- Los canjes ya hechos guardan su propia etiqueta (redemptions), así que
  -- reemplazar la escalera no reescribe la historia.
  DELETE FROM public.campaign_tiers WHERE campaign_id = p_campaign_id;
  PERFORM public.insert_campaign_tiers(p_campaign_id, p_tiers);
END;
$$;

REVOKE ALL ON FUNCTION public.update_campaign_tiers(uuid, jsonb, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_campaign_tiers(uuid, jsonb, jsonb) TO authenticated;

-- ============================================================
-- 5. RESUMEN DE FINANZAS
--
-- La pantalla sumaba en el cliente lo que bajaba, y PostgREST corta en
-- 1000 filas: un mes movido mostraba totales truncados sin avisar.
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_biz_transactions_business_date
  ON public.business_transactions(business_id, transaction_date DESC);

CREATE OR REPLACE FUNCTION public.business_finance_summary(
  p_business_id uuid,
  p_from        timestamptz,
  p_to          timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_income  numeric;
  v_expense numeric;
  v_count   int;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.id = p_business_id AND b.owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Este negocio no es tuyo' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT COALESCE(sum(t.amount) FILTER (WHERE t.type = 'income'), 0),
         COALESCE(sum(t.amount) FILTER (WHERE t.type = 'expense'), 0),
         count(*)::int
    INTO v_income, v_expense, v_count
  FROM public.business_transactions t
  WHERE t.business_id = p_business_id
    AND t.transaction_date >= p_from
    AND (p_to IS NULL OR t.transaction_date < p_to);

  RETURN jsonb_build_object(
    'income',  v_income,
    'expense', v_expense,
    'balance', v_income - v_expense,
    'count',   v_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.business_finance_summary(uuid, timestamptz, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_finance_summary(uuid, timestamptz, timestamptz) TO authenticated;

-- Borrar un movimiento cargado a mano ya lo permite la policy
-- "Business owners manage their transactions" (FOR ALL, 004): no hace falta
-- nada más acá.
