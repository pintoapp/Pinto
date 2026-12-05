-- ============================================================
-- PINTÓ — 027: los negocios no venden por la app
--
-- Decisión del dueño (2026-12-05): "los negocios no cobran por la app, la
-- app lleva gente nomás, yo sí cobro". Se va todo lo de la 024 que servía
-- para que la gente le compre a un negocio: pedidos, Mercado Pago de los
-- negocios (OAuth) y comisión. Queda:
--   - la mensualidad que el negocio le paga a Pintó (business_plan) y
--     Pintó Plus, con su registro en public.payments;
--   - el catálogo (public.products) como vitrina: carta y precios, sin
--     comprar.
--
-- Las tablas de pedidos se borran solo si están vacías. Si alguien llegó a
-- pagar un pedido, quedan como archivo (sin funciones ni avisos que las
-- usen) y la migración lo dice con un NOTICE.
--
-- Idempotente: se puede correr más de una vez.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Funciones que leían pedidos o cuentas de Mercado Pago
-- ------------------------------------------------------------

/** ¿El usuario actual tiene historia con este negocio? (reserva o chat) */
CREATE OR REPLACE FUNCTION public.has_history_with_business(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.business_messages m WHERE m.business_id = p_business_id AND m.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.reservations r JOIN public.campaigns c ON c.id = r.campaign_id
               WHERE c.business_id = p_business_id AND r.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.checkins ch WHERE ch.business_id = p_business_id AND ch.user_id = auth.uid())
  );
$$;
GRANT EXECUTE ON FUNCTION public.has_history_with_business(uuid) TO authenticated;

/** Perfil público de un negocio (sin 'accepts_orders': ya no hay pedidos). */
CREATE OR REPLACE FUNCTION public.business_profile(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'followers', b.followers_count,
    'posts', (SELECT count(*) FROM public.business_posts p WHERE p.business_id = b.id AND p.kind = 'post'),
    'products', (SELECT count(*) FROM public.products pr WHERE pr.business_id = b.id AND pr.is_available),
    'following', EXISTS (SELECT 1 FROM public.business_follows f WHERE f.business_id = b.id AND f.user_id = auth.uid()),
    'is_public', b.status = 'active' AND b.listed_until > now()
  )
  FROM public.businesses b
  WHERE b.id = p_business_id
    AND ((b.status = 'active' AND b.listed_until > now()) OR b.owner_user_id = auth.uid()
         OR public.has_history_with_business(b.id) OR public.get_user_role() = 'admin');
$$;
REVOKE ALL ON FUNCTION public.business_profile(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.business_profile(uuid) TO anon, authenticated;

/** "¡Volvió X a Pintó!" (026) sin la gente que le había comprado: no hay compras. */
CREATE OR REPLACE FUNCTION public.notify_business_comeback(p_business_id uuid)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  n int;
BEGIN
  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_biz.status <> 'active' THEN RETURN 0; END IF;
  IF v_biz.comeback_notified_at > now() - interval '30 days' THEN RETURN 0; END IF;

  UPDATE public.businesses SET comeback_notified_at = now() WHERE id = p_business_id;

  WITH gente AS (
    SELECT f.user_id FROM public.business_follows f
    WHERE f.business_id = p_business_id AND f.notify
    UNION
    SELECT c.user_id FROM public.checkins c WHERE c.business_id = p_business_id
    UNION
    SELECT r.user_id FROM public.reservations r JOIN public.campaigns ca ON ca.id = r.campaign_id
    WHERE ca.business_id = p_business_id
  ), destinatarios AS (
    SELECT g.user_id FROM gente g
    WHERE g.user_id <> v_biz.owner_user_id
      AND NOT EXISTS (SELECT 1 FROM public.business_follows f
                      WHERE f.business_id = p_business_id AND f.user_id = g.user_id AND NOT f.notify)
      AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub
                      WHERE ub.blocker_id = g.user_id AND ub.blocked_id = v_biz.owner_user_id)
    LIMIT 5000
  ), ins AS (
    INSERT INTO public.notification_queue (user_id, title, body, route, data)
    SELECT d.user_id,
           '🎉 ¡Volvió ' || v_biz.name || ' a Pintó!',
           'Mirá qué tiene de nuevo: promos, carta y novedades.',
           '/local?id=' || p_business_id,
           jsonb_build_object('type', 'business_comeback', 'businessId', p_business_id)
    FROM destinatarios d
    RETURNING 1
  )
  SELECT count(*) INTO n FROM ins;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_business_comeback(uuid) FROM public, anon, authenticated;

/** El cron de cada 30 min, sin vencer pedidos impagos. */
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
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.resync_verifications() FROM public, anon, authenticated;

/** Lo que ganó Pintó: mensualidades de negocios y Pintó Plus. Solo admin. */
CREATE OR REPLACE FUNCTION public.platform_earnings(p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF public.get_user_role() IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'Solo admin'; END IF;
  RETURN jsonb_build_object(
    'business_plans', (SELECT COALESCE(sum(amount), 0) FROM public.payments
                       WHERE kind = 'business_plan' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'plus', (SELECT COALESCE(sum(amount), 0) FROM public.payments
             WHERE kind = 'plus' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'active_business_plans', (SELECT count(*) FROM public.businesses WHERE is_verified),
    'active_plus', (SELECT count(*) FROM public.profiles WHERE is_verified)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.platform_earnings(timestamptz, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.platform_earnings(timestamptz, timestamptz) TO authenticated;

-- ------------------------------------------------------------
-- 2. Fuera lo que era solo de pedidos y cobros de negocios
-- ------------------------------------------------------------

DROP FUNCTION IF EXISTS public.business_sales(uuid, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.update_order_status(uuid, text);
DROP FUNCTION IF EXISTS public.expire_unpaid_orders();
DROP FUNCTION IF EXISTS public.business_payments_status(uuid);
DROP FUNCTION IF EXISTS public.disconnect_mercadopago(uuid);

DO $pedidos$
BEGIN
  IF to_regclass('public.orders') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS on_order_notify ON public.orders;

    IF EXISTS (SELECT 1 FROM pg_publication_tables
               WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'orders') THEN
      ALTER PUBLICATION supabase_realtime DROP TABLE public.orders;
    END IF;

    IF EXISTS (SELECT 1 FROM public.orders) THEN
      RAISE NOTICE 'public.orders tiene pedidos: queda como archivo, sin uso.';
    ELSE
      ALTER TABLE public.payments DROP COLUMN IF EXISTS order_id;
      DROP TABLE IF EXISTS public.order_items;
      DROP TABLE public.orders;
    END IF;
  END IF;
END;
$pedidos$;
DROP FUNCTION IF EXISTS public.notify_on_order();

-- Mercado Pago de los negocios: tokens OAuth que ya no sirven. Se borran
-- siempre: guardar tokens de terceros sin usarlos es solo riesgo.
DROP TABLE IF EXISTS public.mp_oauth_states;
DROP TABLE IF EXISTS public.mp_accounts;

-- La comisión ya no existe.
ALTER TABLE public.platform_settings DROP COLUMN IF EXISTS commission_pct;
