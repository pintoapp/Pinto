-- ============================================================
-- PINTÓ — 024: Pagos, comisiones, catálogo y pedidos
--
-- Tres fuentes de ingreso para la plataforma, todas por Mercado Pago:
--
--   1. COMISIÓN POR VENTA. El negocio conecta SU cuenta de Mercado Pago
--      (OAuth de marketplace). Cada pedido pagado en la app se cobra con el
--      token del negocio y `marketplace_fee`: Mercado Pago le acredita al
--      negocio el total menos la comisión, y la comisión a la cuenta de
--      Pintó. Nadie tiene que transferir nada a mano.
--   2. PLANES DE NEGOCIO (Starter / Pro), suscripción mensual a Pintó.
--   3. PINTÓ PLUS para personas, suscripción mensual a Pintó.
--
-- "Verificado" deja de ser una revisión de identidad o un conteo de
-- canjes: verificado = paga. Un negocio con plan pago activo, una persona
-- con Plus activo. Lo mantienen triggers; nadie lo toca a mano.
--
-- Los tokens de Mercado Pago viven en tablas sin ninguna policy: solo las
-- Edge Functions (service role) las leen.
-- ============================================================

-- ------------------------------------------------------------
-- 0. Configuración de la plataforma (una sola fila)
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  commission_pct numeric(5,2) NOT NULL DEFAULT 8 CHECK (commission_pct BETWEEN 0 AND 50),
  plus_price numeric(12,2) NOT NULL DEFAULT 2499,
  currency text NOT NULL DEFAULT 'ARS',
  support_email text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.platform_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_settings_read" ON public.platform_settings;
CREATE POLICY "platform_settings_read" ON public.platform_settings FOR SELECT USING (true);
DROP POLICY IF EXISTS "platform_settings_admin" ON public.platform_settings;
CREATE POLICY "platform_settings_admin" ON public.platform_settings FOR UPDATE
  USING (public.get_user_role() = 'admin') WITH CHECK (public.get_user_role() = 'admin');

-- ------------------------------------------------------------
-- 1. Cuentas de Mercado Pago de los negocios (privado)
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mp_accounts (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  mp_user_id bigint NOT NULL,
  access_token text NOT NULL,
  refresh_token text,
  public_key text,
  live_mode boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mp_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mp_accounts FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.mp_oauth_states (
  state text PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  code_verifier text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mp_oauth_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mp_oauth_states FROM anon, authenticated;

-- Lo único que el cliente necesita saber: si el negocio puede cobrar.
CREATE OR REPLACE FUNCTION public.business_payments_status(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'connected', EXISTS (SELECT 1 FROM public.mp_accounts m WHERE m.business_id = p_business_id),
    'connected_at', (SELECT m.connected_at FROM public.mp_accounts m WHERE m.business_id = p_business_id),
    'commission_pct', (SELECT s.commission_pct FROM public.platform_settings s)
  );
$$;
REVOKE ALL ON FUNCTION public.business_payments_status(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.business_payments_status(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.disconnect_mercadopago(p_business_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_user_id = auth.uid()) THEN
    RAISE EXCEPTION 'No es tu negocio';
  END IF;
  DELETE FROM public.mp_accounts WHERE business_id = p_business_id;
END;
$$;
REVOKE ALL ON FUNCTION public.disconnect_mercadopago(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.disconnect_mercadopago(uuid) TO authenticated;

-- ------------------------------------------------------------
-- 2. Catálogo (la carta / la vidriera que antes estaba en Instagram)
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description text CHECK (char_length(description) <= 500),
  price numeric(12,2) NOT NULL CHECK (price > 0 AND price < 10000000),
  image_url text,
  category text CHECK (char_length(category) <= 40),
  is_available boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_business ON public.products(business_id, sort_order);

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "products_select" ON public.products;
CREATE POLICY "products_select" ON public.products FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id
            AND (b.status = 'active' OR b.owner_user_id = auth.uid()))
  );
DROP POLICY IF EXISTS "products_owner" ON public.products;
CREATE POLICY "products_owner" ON public.products FOR ALL
  USING (EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid()));

-- Tope de productos: 30 en el plan gratis, ilimitado en los pagos.
CREATE OR REPLACE FUNCTION public.enforce_product_quota()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_count int; v_plan public.pricing_plans;
BEGIN
  v_plan := public.business_plan(NEW.business_id);
  IF COALESCE(v_plan.price_monthly, 0) > 0 THEN RETURN NEW; END IF;
  SELECT count(*) INTO v_count FROM public.products WHERE business_id = NEW.business_id;
  IF v_count >= 30 THEN
    RAISE EXCEPTION 'El plan gratis permite hasta 30 productos. Pasate a Starter para cargar todos los que quieras.';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_product_quota ON public.products;
CREATE TRIGGER on_product_quota BEFORE INSERT ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.enforce_product_quota();

-- ------------------------------------------------------------
-- 3. Pedidos
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Lo que se dice en el mostrador: "el pedido K7Q".
  code text NOT NULL DEFAULT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
    'pending_payment', 'paid', 'accepted', 'ready', 'delivered', 'cancelled', 'refunded', 'expired')),
  fulfillment text NOT NULL DEFAULT 'pickup' CHECK (fulfillment IN ('pickup', 'dine_in')),
  subtotal numeric(12,2) NOT NULL CHECK (subtotal > 0),
  commission_pct numeric(5,2) NOT NULL,
  commission_amount numeric(12,2) NOT NULL,
  total numeric(12,2) NOT NULL,
  notes text CHECK (char_length(notes) <= 300),
  mp_preference_id text,
  mp_payment_id text,
  paid_at timestamptz,
  ready_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_business ON public.orders(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_user ON public.orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_pending ON public.orders(created_at) WHERE status = 'pending_payment';

CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  name text NOT NULL,
  unit_price numeric(12,2) NOT NULL,
  qty int NOT NULL CHECK (qty BETWEEN 1 AND 99),
  line_total numeric(12,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON public.order_items(order_id);

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

-- Se crean y se pagan solo desde las Edge Functions (los precios los pone el
-- servidor, nunca el cliente). Acá solo lectura.
DROP POLICY IF EXISTS "orders_select" ON public.orders;
CREATE POLICY "orders_select" ON public.orders FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
  );
DROP POLICY IF EXISTS "order_items_select" ON public.order_items;
CREATE POLICY "order_items_select" ON public.order_items FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND (
    o.user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = o.business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin')));

-- El negocio avanza el pedido; el cliente solo cancela uno sin pagar.
CREATE OR REPLACE FUNCTION public.update_order_status(p_order_id uuid, p_status text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_order public.orders;
  v_owner uuid;
  v_ok boolean := false;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido inexistente'; END IF;
  SELECT b.owner_user_id INTO v_owner FROM public.businesses b WHERE b.id = v_order.business_id;

  IF v_owner = auth.uid() THEN
    v_ok := (v_order.status, p_status) IN (
      ('paid', 'accepted'), ('paid', 'ready'), ('accepted', 'ready'),
      ('ready', 'delivered'), ('accepted', 'delivered'), ('paid', 'delivered'));
  ELSIF v_order.user_id = auth.uid() THEN
    v_ok := v_order.status = 'pending_payment' AND p_status = 'cancelled';
  END IF;

  IF NOT v_ok THEN
    RAISE EXCEPTION 'No se puede pasar el pedido de "%" a "%"', v_order.status, p_status;
  END IF;

  UPDATE public.orders
  SET status = p_status, updated_at = now(),
      ready_at = CASE WHEN p_status = 'ready' THEN now() ELSE ready_at END
  WHERE id = p_order_id;

  RETURN jsonb_build_object('ok', true, 'status', p_status);
END;
$$;
REVOKE ALL ON FUNCTION public.update_order_status(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_order_status(uuid, text) TO authenticated;

-- Avisos de pedido a cada lado.
CREATE OR REPLACE FUNCTION public.notify_on_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_biz public.businesses;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  SELECT * INTO v_biz FROM public.businesses WHERE id = NEW.business_id;

  IF NEW.status = 'paid' THEN
    PERFORM public.enqueue_notification(v_biz.owner_user_id,
      '🧾 Pedido nuevo · #' || NEW.code,
      'Te pagaron $' || to_char(NEW.total, 'FM999G999G990') || '. Tocá para prepararlo.',
      '/negocio/pedidos', jsonb_build_object('type', 'order_new', 'orderId', NEW.id));
    PERFORM public.enqueue_notification(NEW.user_id,
      'Pago aprobado ✅',
      v_biz.name || ' recibió tu pedido #' || NEW.code || '.',
      '/pedidos', jsonb_build_object('type', 'order_status', 'orderId', NEW.id));
  ELSIF NEW.status = 'accepted' THEN
    PERFORM public.enqueue_notification(NEW.user_id, v_biz.name,
      'Están preparando tu pedido #' || NEW.code || '.',
      '/pedidos', jsonb_build_object('type', 'order_status', 'orderId', NEW.id));
  ELSIF NEW.status = 'ready' THEN
    PERFORM public.enqueue_notification(NEW.user_id, '🔔 ¡Tu pedido está listo!',
      'Pasá a retirarlo por ' || v_biz.name || '. Código #' || NEW.code || '.',
      '/pedidos', jsonb_build_object('type', 'order_ready', 'orderId', NEW.id));
  ELSIF NEW.status = 'refunded' THEN
    PERFORM public.enqueue_notification(NEW.user_id, 'Te devolvimos la plata',
      'Se reintegró el pago del pedido #' || NEW.code || ' en ' || v_biz.name || '.',
      '/pedidos', jsonb_build_object('type', 'order_status', 'orderId', NEW.id));
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_order_notify ON public.orders;
CREATE TRIGGER on_order_notify AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.notify_on_order();

-- Pedidos que nunca se pagaron: a la hora se dan por vencidos.
CREATE OR REPLACE FUNCTION public.expire_unpaid_orders()
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  WITH x AS (
    UPDATE public.orders SET status = 'expired', updated_at = now()
    WHERE status = 'pending_payment' AND created_at < now() - interval '1 hour'
    RETURNING 1)
  SELECT count(*)::int FROM x;
$$;
REVOKE ALL ON FUNCTION public.expire_unpaid_orders() FROM public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. Registro de pagos (la contabilidad de la plataforma)
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('order', 'business_plan', 'plus')),
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  amount numeric(12,2) NOT NULL,
  -- Lo que le queda a Pintó: la comisión en un pedido, el total en una suscripción.
  platform_fee numeric(12,2) NOT NULL DEFAULT 0,
  mp_payment_id text UNIQUE,
  status text NOT NULL,
  status_detail text,
  raw jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_created ON public.payments(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_business ON public.payments(business_id, created_at DESC);

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payments_select" ON public.payments;
CREATE POLICY "payments_select" ON public.payments FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
  );
REVOKE INSERT, UPDATE, DELETE ON public.payments FROM anon, authenticated;

-- ------------------------------------------------------------
-- 5. Suscripciones: planes de negocio y Pintó Plus
-- ------------------------------------------------------------

ALTER TABLE public.business_subscriptions
  ADD COLUMN IF NOT EXISTS mp_preapproval_id text,
  ADD COLUMN IF NOT EXISTS amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_subs_preapproval
  ON public.business_subscriptions(mp_preapproval_id) WHERE mp_preapproval_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'plus' CHECK (plan IN ('plus')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'cancelled')),
  amount numeric(12,2) NOT NULL,
  mp_preapproval_id text UNIQUE,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_subs_user ON public.user_subscriptions(user_id, status);
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_subs_select_own" ON public.user_subscriptions;
CREATE POLICY "user_subs_select_own" ON public.user_subscriptions FOR SELECT
  USING (user_id = auth.uid() OR public.get_user_role() = 'admin');
REVOKE INSERT, UPDATE, DELETE ON public.user_subscriptions FROM anon, authenticated;

-- ------------------------------------------------------------
-- 6. VERIFICADO = PAGA
-- ------------------------------------------------------------

-- Fuera la verificación por canjes (020) y la solicitud manual de identidad.
DROP TRIGGER IF EXISTS on_checkin_verify_business ON public.checkins;
DROP FUNCTION IF EXISTS public.verify_on_checkin();
DROP FUNCTION IF EXISTS public.maybe_verify_business(uuid);
UPDATE public.profiles SET verification_requested_at = NULL WHERE verification_requested_at IS NOT NULL;

-- Plan pago vigente de un negocio. 'active' + sin vencer, o cancelado pero
-- todavía dentro del período que ya pagó.
CREATE OR REPLACE FUNCTION public.business_has_paid_plan(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.business_subscriptions s
    JOIN public.pricing_plans p ON p.id = s.plan_id
    WHERE s.business_id = p_business_id
      AND p.price_monthly > 0
      AND s.status IN ('active', 'cancelled')
      AND (s.ends_at IS NULL OR s.ends_at > now())
      AND (s.status = 'active' OR s.ends_at IS NOT NULL)
  );
$$;

CREATE OR REPLACE FUNCTION public.user_has_plus(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_subscriptions s
    WHERE s.user_id = p_user_id
      AND (s.status = 'active' OR (s.status IN ('cancelled', 'paused') AND s.current_period_end > now()))
  );
$$;

-- business_plan() tiene que ignorar suscripciones vencidas o canceladas
-- fuera de período (antes solo miraba status='active').
CREATE OR REPLACE FUNCTION public.business_plan(p_business_id uuid)
RETURNS public.pricing_plans
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT p FROM public.business_subscriptions s
     JOIN public.pricing_plans p ON p.id = s.plan_id
     WHERE s.business_id = p_business_id
       AND s.status IN ('active', 'cancelled')
       AND (s.ends_at IS NULL OR s.ends_at > now())
       AND (s.status = 'active' OR s.ends_at IS NOT NULL)
     ORDER BY p.price_monthly DESC, s.starts_at DESC
     LIMIT 1),
    (SELECT p FROM public.pricing_plans p WHERE p.slug = 'free')
  );
$$;

CREATE OR REPLACE FUNCTION public.sync_business_verified(p_business_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_paid boolean; v_was boolean;
BEGIN
  v_paid := public.business_has_paid_plan(p_business_id);
  SELECT is_verified INTO v_was FROM public.businesses WHERE id = p_business_id;
  IF v_was IS DISTINCT FROM v_paid THEN
    UPDATE public.businesses SET is_verified = v_paid, updated_at = now() WHERE id = p_business_id;
    IF v_paid THEN
      PERFORM public.enqueue_notification(
        (SELECT owner_user_id FROM public.businesses WHERE id = p_business_id),
        '✅ Tu negocio quedó verificado',
        'Gracias por sumarte. Ya tenés la insignia, más promos activas y podés destacarte en la portada.',
        '/negocio', jsonb_build_object('type', 'business_verified', 'businessId', p_business_id));
    ELSE
      -- Sin plan pago, nada destacado (destacar es de verificados).
      UPDATE public.campaigns SET is_featured = false WHERE business_id = p_business_id AND is_featured;
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_user_verified(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_plus boolean; v_was boolean;
BEGIN
  v_plus := public.user_has_plus(p_user_id);
  SELECT is_verified INTO v_was FROM public.profiles WHERE id = p_user_id;
  IF v_was IS DISTINCT FROM v_plus THEN
    UPDATE public.profiles SET is_verified = v_plus WHERE id = p_user_id;
    IF v_plus THEN
      PERFORM public.enqueue_notification(p_user_id, '✨ Ya sos Pintó Plus',
        'Tenés la insignia de verificado. La gente confía más en sumarse a tus planes.',
        '/perfil', jsonb_build_object('type', 'plus_active'));
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.on_business_sub_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.sync_business_verified(COALESCE(NEW.business_id, OLD.business_id));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS on_business_sub_verify ON public.business_subscriptions;
CREATE TRIGGER on_business_sub_verify AFTER INSERT OR UPDATE OR DELETE ON public.business_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.on_business_sub_change();

CREATE OR REPLACE FUNCTION public.on_user_sub_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.sync_user_verified(COALESCE(NEW.user_id, OLD.user_id));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS on_user_sub_verify ON public.user_subscriptions;
CREATE TRIGGER on_user_sub_verify AFTER INSERT OR UPDATE OR DELETE ON public.user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.on_user_sub_change();

-- Recalcular todo: quien estaba verificado a mano o por canjes, y no paga,
-- deja de estarlo. Los admins y los negocios de demo no tienen excepción.
DO $resync$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.businesses LOOP PERFORM public.sync_business_verified(r.id); END LOOP;
  FOR r IN SELECT id FROM public.profiles WHERE is_verified LOOP PERFORM public.sync_user_verified(r.id); END LOOP;
END;
$resync$;

-- Vencimientos: una suscripción cancelada vence sola al final del período
-- que pagó; nadie más dispara el trigger, así que lo hace el cron diario.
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
  PERFORM public.expire_unpaid_orders();
  PERFORM public.warn_expiring_listings();
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.resync_verifications() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_business_verified(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_user_verified(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.business_has_paid_plan(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_has_plus(uuid) TO authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'resync-verifications') THEN
      PERFORM cron.unschedule('resync-verifications');
    END IF;
    PERFORM cron.schedule('resync-verifications', '*/30 * * * *', 'select public.resync_verifications();');
  END IF;
END;
$cron$;

-- El panel ya no muestra "faltan N canjes": muestra qué da cada plan.
CREATE OR REPLACE FUNCTION public.business_limits(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_plan     public.pricing_plans;
  v_active   int;
  v_featured int;
  v_products int;
  v_verified boolean;
  v_max      int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_user_id = auth.uid())
     AND public.get_user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'No es tu negocio';
  END IF;

  v_plan := public.business_plan(p_business_id);
  v_verified := public.business_has_paid_plan(p_business_id);

  SELECT count(*) INTO v_active FROM public.campaigns c WHERE c.business_id = p_business_id AND c.status = 'active';
  SELECT count(*) INTO v_featured FROM public.campaigns c WHERE c.business_id = p_business_id AND c.is_featured;
  SELECT count(*) INTO v_products FROM public.products p WHERE p.business_id = p_business_id;

  v_max := v_plan.max_campaigns;
  IF NOT v_verified THEN
    v_max := LEAST(COALESCE(v_max, 2147483647), public.unverified_max_campaigns());
  END IF;

  RETURN jsonb_build_object(
    'plan',       jsonb_build_object('slug', v_plan.slug, 'name', v_plan.name,
                                     'price_monthly', v_plan.price_monthly, 'features', v_plan.features),
    'campaigns',  jsonb_build_object('used', v_active, 'max', v_max),
    'featured',   jsonb_build_object('used', v_featured, 'max', CASE WHEN v_verified THEN v_plan.max_featured ELSE 0 END),
    'products',   jsonb_build_object('used', v_products, 'max', CASE WHEN v_verified THEN NULL ELSE 30 END),
    'can_create', v_max IS NULL OR v_active < v_max,
    'max_tiers',  COALESCE((v_plan.features ->> 'tiers')::int, 1),
    'verification', jsonb_build_object('verified', v_verified, 'via', 'plan')
  );
END;
$$;
REVOKE ALL ON FUNCTION public.business_limits(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_limits(uuid) TO authenticated;

-- ------------------------------------------------------------
-- 6b. EL NEGOCIO PAGA PARA APARECER
--
-- Modelo: 30 días de prueba gratis al crear el negocio. Después, para
-- seguir visible hace falta un plan pago al día. Si deja de pagar, 3 días
-- de gracia con avisos al dueño y después desaparece SOLO, sin que nadie
-- toque nada: `listed_until` es una fecha y las policies comparan contra
-- now(), así que el corte es exacto al minuto y no depende de un cron.
--
-- Prolijo para los usuarios: un negocio oculto deja de estar en Inicio,
-- Explorar, el mapa, las promos, el catálogo y las publicaciones. Pero
-- quien ya tiene un pedido, una reserva o un chat con él lo sigue viendo
-- (si no, su historial quedaría con agujeros).
-- ------------------------------------------------------------

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS listed_until timestamptz,
  ADD COLUMN IF NOT EXISTS listing_warned_at timestamptz;

-- Los que ya existen arrancan con 30 días de prueba desde hoy.
UPDATE public.businesses
SET trial_ends_at = now() + interval '30 days', listed_until = now() + interval '30 days'
WHERE trial_ends_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_businesses_listed ON public.businesses(listed_until) WHERE status = 'active';

CREATE OR REPLACE FUNCTION public.listing_grace() RETURNS interval
LANGUAGE sql IMMUTABLE AS $$ SELECT interval '3 days' $$;

-- Prueba gratis al crear. Va aparte de force_business_unverified (020)
-- para no reescribirla.
CREATE OR REPLACE FUNCTION public.set_business_trial()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') AND NEW.trial_ends_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  NEW.trial_ends_at := now() + interval '30 days';
  NEW.listed_until  := NEW.trial_ends_at;
  NEW.listing_warned_at := NULL;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_business_insert_trial ON public.businesses;
CREATE TRIGGER on_business_insert_trial BEFORE INSERT ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.set_business_trial();

-- El dueño no se extiende la visibilidad editando su fila.
CREATE OR REPLACE FUNCTION public.protect_business_listing()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin')
     OR public.get_user_role() = 'admin' THEN
    RETURN NEW;
  END IF;
  NEW.trial_ends_at := OLD.trial_ends_at;
  NEW.listed_until := OLD.listed_until;
  NEW.listing_warned_at := OLD.listing_warned_at;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_business_protect_listing ON public.businesses;
CREATE TRIGGER on_business_protect_listing BEFORE UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.protect_business_listing();

/** ¿Se muestra al público? Una sola definición para todas las policies. */
CREATE OR REPLACE FUNCTION public.business_is_public(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.businesses b
                 WHERE b.id = p_business_id AND b.status = 'active' AND b.listed_until > now());
$$;
GRANT EXECUTE ON FUNCTION public.business_is_public(uuid) TO anon, authenticated;

/** ¿El usuario actual tiene historia con este negocio? (pedido, reserva o chat) */
CREATE OR REPLACE FUNCTION public.has_history_with_business(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.business_id = p_business_id AND o.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.business_messages m WHERE m.business_id = p_business_id AND m.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.reservations r JOIN public.campaigns c ON c.id = r.campaign_id
               WHERE c.business_id = p_business_id AND r.user_id = auth.uid())
  );
$$;
GRANT EXECUTE ON FUNCTION public.has_history_with_business(uuid) TO authenticated;

DROP POLICY IF EXISTS "businesses_select" ON public.businesses;
CREATE POLICY "businesses_select" ON public.businesses FOR SELECT
  USING (
    (status = 'active' AND listed_until > now())
    OR owner_user_id = auth.uid()
    OR public.get_user_role() = 'admin'
    OR public.has_history_with_business(id)
  );

DROP POLICY IF EXISTS "campaigns_select" ON public.campaigns;
CREATE POLICY "campaigns_select" ON public.campaigns FOR SELECT
  USING (
    (status = 'active' AND public.business_is_public(business_id))
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
    -- Quien reservó sigue viendo la promo de su reserva.
    OR EXISTS (SELECT 1 FROM public.reservations r WHERE r.campaign_id = campaigns.id AND r.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "products_select" ON public.products;
CREATE POLICY "products_select" ON public.products FOR SELECT
  USING (
    public.business_is_public(business_id)
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
  );

/** Recalcula hasta cuándo se muestra el negocio según su prueba y sus pagos. */
CREATE OR REPLACE FUNCTION public.sync_business_listing(p_business_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_paid_until timestamptz;
  v_trial timestamptz;
  v_until timestamptz;
BEGIN
  SELECT max(CASE WHEN s.ends_at IS NULL AND s.status = 'active' THEN 'infinity'::timestamptz
                  ELSE s.ends_at END)
  INTO v_paid_until
  FROM public.business_subscriptions s
  JOIN public.pricing_plans p ON p.id = s.plan_id
  WHERE s.business_id = p_business_id AND p.price_monthly > 0
    AND s.status IN ('active', 'cancelled', 'paused');

  SELECT trial_ends_at INTO v_trial FROM public.businesses WHERE id = p_business_id;

  v_until := GREATEST(COALESCE(v_trial, '-infinity'), COALESCE(v_paid_until + public.listing_grace(), '-infinity'));
  IF v_until = '-infinity' THEN v_until := now(); END IF;

  UPDATE public.businesses
  SET listed_until = v_until,
      listing_warned_at = CASE WHEN v_until > COALESCE(listed_until, now()) THEN NULL ELSE listing_warned_at END
  WHERE id = p_business_id AND listed_until IS DISTINCT FROM v_until;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_business_listing(uuid) FROM public, anon, authenticated;

-- El trigger de suscripciones recalcula visibilidad Y verificado.
CREATE OR REPLACE FUNCTION public.on_business_sub_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.sync_business_listing(COALESCE(NEW.business_id, OLD.business_id));
  PERFORM public.sync_business_verified(COALESCE(NEW.business_id, OLD.business_id));
  RETURN NULL;
END;
$$;

/**
 * Avisos al dueño antes del corte: a 3 días y a 1 día, una vez cada uno.
 * Y uno el día que se oculta, para que no lo descubra por un cliente.
 */
CREATE OR REPLACE FUNCTION public.warn_expiring_listings()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; n int := 0; v_left interval;
BEGIN
  FOR r IN
    SELECT b.id, b.owner_user_id, b.name, b.listed_until, b.listing_warned_at, b.trial_ends_at
    FROM public.businesses b
    WHERE b.status = 'active'
      AND b.listed_until < now() + interval '3 days'
      AND b.listed_until > now() - interval '1 day'
      AND (b.listing_warned_at IS NULL OR b.listing_warned_at < now() - interval '20 hours')
  LOOP
    v_left := r.listed_until - now();
    PERFORM public.enqueue_notification(r.owner_user_id,
      CASE WHEN v_left <= interval '0' THEN '🔒 ' || r.name || ' ya no se muestra en Pintó'
           WHEN v_left < interval '1 day' THEN '⏰ Mañana ' || r.name || ' deja de aparecer'
           ELSE '⏰ En ' || ceil(extract(epoch FROM v_left) / 86400)::int || ' días ' || r.name || ' deja de aparecer' END,
      CASE WHEN v_left <= interval '0' THEN 'Tus clientes ya no te encuentran. Reactivá tu plan y volvés a aparecer al instante.'
           WHEN r.trial_ends_at > now() - interval '1 day' AND r.listed_until <= r.trial_ends_at
             THEN 'Termina tu prueba gratis. Elegí un plan para que te sigan encontrando.'
           ELSE 'No pudimos cobrar tu plan. Revisá tu medio de pago en Mercado Pago.' END,
      '/negocio/plan', jsonb_build_object('type', 'listing_expiring', 'businessId', r.id));
    UPDATE public.businesses SET listing_warned_at = now() WHERE id = r.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.warn_expiring_listings() FROM public, anon, authenticated;

-- Estado para el panel del dueño.
CREATE OR REPLACE FUNCTION public.business_listing_status(p_business_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE b public.businesses;
BEGIN
  SELECT * INTO b FROM public.businesses WHERE id = p_business_id;
  IF NOT FOUND OR (b.owner_user_id <> auth.uid() AND public.get_user_role() IS DISTINCT FROM 'admin') THEN
    RAISE EXCEPTION 'No es tu negocio';
  END IF;
  RETURN jsonb_build_object(
    'visible', b.status = 'active' AND b.listed_until > now(),
    'listed_until', b.listed_until,
    'in_trial', b.trial_ends_at > now() AND NOT public.business_has_paid_plan(b.id),
    'trial_ends_at', b.trial_ends_at,
    'paid', public.business_has_paid_plan(b.id),
    'suspended', b.status = 'suspended'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.business_listing_status(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_listing_status(uuid) TO authenticated;

-- ------------------------------------------------------------
-- 7. Números
-- ------------------------------------------------------------

-- Ventas del negocio en un rango (para su panel de ventas).
CREATE OR REPLACE FUNCTION public.business_sales(p_business_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_user_id = auth.uid())
     AND public.get_user_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'No es tu negocio';
  END IF;
  RETURN (
    SELECT jsonb_build_object(
      'orders', count(*),
      'gross', COALESCE(sum(o.total), 0),
      'commission', COALESCE(sum(o.commission_amount), 0),
      'net', COALESCE(sum(o.total - o.commission_amount), 0),
      'avg_ticket', COALESCE(round(avg(o.total), 2), 0),
      'customers', count(DISTINCT o.user_id)
    )
    FROM public.orders o
    WHERE o.business_id = p_business_id
      AND o.status IN ('paid', 'accepted', 'ready', 'delivered')
      AND o.paid_at >= p_from AND o.paid_at < p_to
  );
END;
$$;
REVOKE ALL ON FUNCTION public.business_sales(uuid, timestamptz, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.business_sales(uuid, timestamptz, timestamptz) TO authenticated;

-- Lo que ganó Pintó: comisiones + suscripciones. Solo admin.
CREATE OR REPLACE FUNCTION public.platform_earnings(p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF public.get_user_role() IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'Solo admin'; END IF;
  RETURN jsonb_build_object(
    'commissions', (SELECT COALESCE(sum(platform_fee), 0) FROM public.payments
                    WHERE kind = 'order' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'gmv', (SELECT COALESCE(sum(amount), 0) FROM public.payments
            WHERE kind = 'order' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'business_plans', (SELECT COALESCE(sum(amount), 0) FROM public.payments
                       WHERE kind = 'business_plan' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'plus', (SELECT COALESCE(sum(amount), 0) FROM public.payments
             WHERE kind = 'plus' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'orders', (SELECT count(*) FROM public.payments
               WHERE kind = 'order' AND status = 'approved' AND created_at >= p_from AND created_at < p_to),
    'active_business_plans', (SELECT count(*) FROM public.businesses WHERE is_verified),
    'active_plus', (SELECT count(*) FROM public.profiles WHERE is_verified),
    'connected_businesses', (SELECT count(*) FROM public.mp_accounts)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.platform_earnings(timestamptz, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.platform_earnings(timestamptz, timestamptz) TO authenticated;

-- Realtime para que el panel del negocio vea entrar los pedidos al instante.
DO $rt$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END;
$rt$;
