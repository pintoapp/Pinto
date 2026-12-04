-- ============================================================
-- PINTÓ — 022: Planes — alta atómica, solicitudes y cupo
-- Ejecutar DESPUÉS de 021_seguridad_y_push_web.sql
--
-- Tres cosas que el cliente hacía en varios pasos sueltos y que por eso
-- se rompían en carrera:
--
--  1. Crear un plan eran dos inserts (plan + membresía del creador). Si el
--     segundo fallaba quedaba un plan huérfano sin creador adentro, que no
--     tenía chat ni fotos. Y el tope de "5 planes activos" se contaba en el
--     cliente antes de insertar: dos toques seguidos pasaban los dos.
--
--  2. Aceptar una solicitud eran tres requests (marcar, insertar miembro,
--     contar y quizás pasar a 'full'), sin mirar ningún error. Con dos
--     solicitudes aceptadas a la vez el plan se pasaba del cupo, y si el
--     insert del miembro fallaba la solicitud quedaba "aceptada" con la
--     persona afuera.
--
--  3. 'full' no volvía nunca a 'open': si alguien se iba de un plan lleno,
--     el plan seguía figurando lleno y no se podía pedir unirse.
--
-- Todo es idempotente: se puede correr dos veces.
-- ============================================================

DO $preflight$
BEGIN
  IF to_regclass('public.social_plans') IS NULL
     OR to_regclass('public.social_plan_members') IS NULL
     OR to_regclass('public.social_plan_requests') IS NULL THEN
    RAISE EXCEPTION 'Faltan migraciones previas (003_sprint2.sql)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'social_plans' AND column_name = 'members_count'
  ) THEN
    RAISE EXCEPTION 'Falta 017_privacidad_social.sql (social_plans.members_count)';
  END IF;
END;
$preflight$;

-- ============================================================
-- 1. ESTADO open <-> full SEGÚN EL CUPO
--
-- members_count lo mantiene update_plan_counters (017) con un UPDATE sobre
-- social_plans; este BEFORE UPDATE se monta en ese mismo UPDATE y ajusta el
-- estado. También cubre que el creador cambie max_members.
--
-- 'closed' y 'cancelled' no se tocan: son decisiones de una persona o de la
-- limpieza automática, no consecuencia del cupo.
-- ============================================================

CREATE OR REPLACE FUNCTION public.sync_plan_status_with_capacity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('open', 'full') THEN
    IF NEW.max_members IS NOT NULL AND NEW.members_count >= NEW.max_members THEN
      NEW.status := 'full';
    ELSE
      NEW.status := 'open';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_plan_status_with_capacity() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS on_plan_capacity_status ON public.social_plans;
CREATE TRIGGER on_plan_capacity_status
  BEFORE INSERT OR UPDATE OF members_count, max_members, status ON public.social_plans
  FOR EACH ROW EXECUTE FUNCTION public.sync_plan_status_with_capacity();

-- Resincroniza lo que ya quedó desfasado (planes 'full' con lugar libre).
UPDATE public.social_plans
SET status = CASE
  WHEN max_members IS NOT NULL AND members_count >= max_members THEN 'full'
  ELSE 'open'
END
WHERE status IN ('open', 'full')
  AND status IS DISTINCT FROM CASE
    WHEN max_members IS NOT NULL AND members_count >= max_members THEN 'full'
    ELSE 'open'
  END;

-- ============================================================
-- 2. CREAR UN PLAN (plan + creador como miembro, en una transacción)
--
-- El advisory lock por usuario serializa los envíos de una misma persona:
-- con el doble toque, el segundo espera al primero y ya ve su plan al
-- contar los activos. Los demás usuarios no se bloquean entre sí.
--
-- La fecha se compara con el día de Argentina, no con current_date del
-- servidor (UTC): a las 22 h de acá el servidor ya está en mañana y
-- rechazaría los planes de "hoy".
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_social_plan(
  p_title         text,
  p_description   text,
  p_plan_date     date,
  p_plan_time     time,
  p_meeting_point text,
  p_max_members   int,
  p_visibility    text,
  p_campaign_id   uuid    DEFAULT NULL,
  p_category_id   uuid    DEFAULT NULL,
  p_latitude      numeric DEFAULT NULL,
  p_longitude     numeric DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_hoy     date := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
  v_activos int;
  v_plan_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Iniciá sesión para crear un plan' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_title IS NULL OR btrim(p_title) = '' THEN
    RAISE EXCEPTION 'El plan necesita un título' USING ERRCODE = 'check_violation';
  END IF;
  IF p_plan_date IS NULL OR p_plan_date < v_hoy THEN
    RAISE EXCEPTION 'La fecha del plan no puede ser anterior a hoy' USING ERRCODE = 'check_violation';
  END IF;
  IF p_max_members IS NULL OR p_max_members < 2 OR p_max_members > 50 THEN
    RAISE EXCEPTION 'El grupo tiene que ser de 2 a 50 personas' USING ERRCODE = 'check_violation';
  END IF;
  IF p_visibility IS NULL OR p_visibility NOT IN ('public', 'private') THEN
    RAISE EXCEPTION 'Visibilidad inválida' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('create_social_plan:' || v_uid::text));

  SELECT count(*) INTO v_activos
  FROM public.social_plans
  WHERE creator_id = v_uid AND status IN ('open', 'full');
  IF v_activos >= 5 THEN
    RAISE EXCEPTION 'Tenés 5 planes activos. Cerrá o cancelá alguno antes de crear otro.'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.social_plans (
    creator_id, campaign_id, category_id, title, description, plan_date, plan_time,
    meeting_point, max_members, visibility, latitude, longitude, status
  ) VALUES (
    v_uid, p_campaign_id, p_category_id, btrim(p_title), NULLIF(btrim(p_description), ''),
    p_plan_date, p_plan_time, NULLIF(btrim(p_meeting_point), ''), p_max_members,
    p_visibility, p_latitude, p_longitude, 'open'
  )
  RETURNING id INTO v_plan_id;

  INSERT INTO public.social_plan_members (plan_id, user_id, role)
  VALUES (v_plan_id, v_uid, 'creator');

  RETURN v_plan_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_social_plan(text, text, date, time, text, int, text, uuid, uuid, numeric, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_social_plan(text, text, date, time, text, int, text, uuid, uuid, numeric, numeric) TO authenticated;

-- ============================================================
-- 3. ACEPTAR / RECHAZAR SOLICITUDES
--
-- FOR UPDATE sobre la fila del plan serializa las aceptaciones del mismo
-- plan: la segunda espera, ve el members_count ya incrementado y corta si
-- no hay lugar. Orden de locks siempre plan → solicitud, para no
-- entrelazarse con nadie.
--
-- Los errores para la persona van con check_violation (23514), igual que
-- los límites de 018: el cliente muestra el mensaje tal cual.
-- ============================================================

CREATE OR REPLACE FUNCTION public.accept_plan_request(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_plan_id uuid;
  v_plan    public.social_plans%ROWTYPE;
  v_req     public.social_plan_requests%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Iniciá sesión' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT plan_id INTO v_plan_id FROM public.social_plan_requests WHERE id = p_request_id;
  IF v_plan_id IS NULL THEN
    RAISE EXCEPTION 'La solicitud ya no existe' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_plan FROM public.social_plans WHERE id = v_plan_id FOR UPDATE;
  IF v_plan.creator_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Sólo quien organiza el plan puede responder solicitudes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_req FROM public.social_plan_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Esta solicitud ya fue respondida' USING ERRCODE = 'check_violation';
  END IF;

  IF v_plan.status IN ('cancelled', 'closed') THEN
    RAISE EXCEPTION 'El plan ya no está activo' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.social_plan_members m
    WHERE m.plan_id = v_plan.id AND m.user_id = v_req.user_id
  ) THEN
    IF v_plan.max_members IS NOT NULL AND v_plan.members_count >= v_plan.max_members THEN
      RAISE EXCEPTION 'El plan está completo: no quedan lugares' USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO public.social_plan_members (plan_id, user_id, role)
    VALUES (v_plan.id, v_req.user_id, 'member')
    ON CONFLICT (plan_id, user_id) DO NOTHING;
  END IF;

  UPDATE public.social_plan_requests
  SET status = 'accepted', responded_at = now()
  WHERE id = p_request_id;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_plan_request(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_plan_request(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_plan_request(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_plan_id uuid;
  v_creator uuid;
  v_status  text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Iniciá sesión' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT plan_id INTO v_plan_id FROM public.social_plan_requests WHERE id = p_request_id;
  IF v_plan_id IS NULL THEN
    RAISE EXCEPTION 'La solicitud ya no existe' USING ERRCODE = 'check_violation';
  END IF;

  SELECT creator_id INTO v_creator FROM public.social_plans WHERE id = v_plan_id FOR UPDATE;
  IF v_creator IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Sólo quien organiza el plan puede responder solicitudes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT status INTO v_status FROM public.social_plan_requests WHERE id = p_request_id FOR UPDATE;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Esta solicitud ya fue respondida' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.social_plan_requests
  SET status = 'rejected', responded_at = now()
  WHERE id = p_request_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reject_plan_request(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reject_plan_request(uuid) TO authenticated;
