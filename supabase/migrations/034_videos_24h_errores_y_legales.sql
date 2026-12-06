-- ============================================================
-- PINTÓ — 034: videos de 24 h, archivos que se borran de verdad,
--              errores de la app y botón de arrepentimiento
--
-- 1. VIDEOS QUE DURAN UN DÍA. Todo video (publicación, historia o momento
--    de un plan) vence a las 24 h y se borra con su archivo. Las fotos
--    siguen como estaban. La app los comprime antes de subir (~720p, ~1
--    Mbps) y el bucket ya no acepta archivos de más de 10 MB.
--
-- 2. ARCHIVOS QUE SE BORRAN DE VERDAD. Hasta acá las historias vencidas se
--    borraban de la base pero su archivo seguía en Storage (y se paga por
--    GB), y la cola storage_cleanup_queue (015) nunca se vaciaba: no había
--    cron que llamara a la función cleanup-storage. Ahora cada 15 min:
--    cleanup_expired_media() encola los archivos y borra las filas, y se
--    llama a cleanup-storage, que los borra por la API de Storage.
--
-- 3. ERRORES DE LA APP. Cuando la app se rompe en el teléfono de alguien,
--    queda registrado en client_errors y el admin lo ve en su panel.
--
-- 4. BOTÓN DE ARREPENTIMIENTO (Res. 424/2020, Argentina). Cualquiera puede
--    pedir la revocación de una contratación hecha por la app; queda en
--    withdrawal_requests con un número de trámite, y el admin la ve.
--
-- Idempotente. Requiere la 031 (media_type).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Videos de 24 h
-- ------------------------------------------------------------

UPDATE storage.buckets SET file_size_limit = 10485760   -- 10 MB
WHERE id IN ('business-media', 'plan-photos');

ALTER TABLE public.plan_photos ADD COLUMN IF NOT EXISTS expires_at timestamptz;

/** La de la 025 + los videos vencen a las 24 h (también las publicaciones). */
CREATE OR REPLACE FUNCTION public.prepare_post()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    NEW.likes_count := COALESCE(OLD.likes_count, 0);
    NEW.views_count := COALESCE(OLD.views_count, 0);
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.expires_at := CASE WHEN NEW.kind = 'story' OR NEW.media_type = 'video'
                           THEN now() + interval '24 hours' ELSE NULL END;
  ELSE
    NEW.kind := OLD.kind;
    NEW.media_type := OLD.media_type;
    NEW.media_url := OLD.media_url;
    NEW.expires_at := OLD.expires_at;
    NEW.created_at := OLD.created_at;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_plan_photo()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.expires_at := CASE WHEN NEW.media_type = 'video' THEN now() + interval '24 hours' ELSE NULL END;
  ELSE
    NEW.media_type := OLD.media_type;
    NEW.expires_at := OLD.expires_at;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_plan_photo_prepare ON public.plan_photos;
CREATE TRIGGER on_plan_photo_prepare BEFORE INSERT OR UPDATE ON public.plan_photos
  FOR EACH ROW EXECUTE FUNCTION public.prepare_plan_photo();

-- Videos subidos antes de esta migración: 24 h desde que se subieron.
UPDATE public.business_posts SET expires_at = created_at + interval '24 hours'
WHERE media_type = 'video' AND expires_at IS NULL;
UPDATE public.plan_photos SET expires_at = created_at + interval '24 hours'
WHERE media_type = 'video' AND expires_at IS NULL;

-- El muro (032) sin los videos vencidos, aunque el barrido no haya pasado.
DROP FUNCTION IF EXISTS public.posts_feed(timestamptz, int, boolean);
CREATE OR REPLACE FUNCTION public.posts_feed(p_before timestamptz DEFAULT NULL, p_limit int DEFAULT 15, p_only_following boolean DEFAULT false)
RETURNS TABLE (
  id uuid, business_id uuid, business_name text, logo_url text, is_verified boolean,
  media_url text, media_type text, caption text, product_id uuid, product_name text, product_price numeric,
  campaign_id uuid, campaign_title text, likes_count int, liked boolean, following boolean, created_at timestamptz,
  expires_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.id, b.id, b.name, b.logo_url, b.is_verified,
         p.media_url, p.media_type, p.caption, p.product_id, pr.name, pr.price,
         p.campaign_id, c.title, p.likes_count,
         EXISTS (SELECT 1 FROM public.post_likes l WHERE l.post_id = p.id AND l.user_id = auth.uid()),
         f.user_id IS NOT NULL,
         p.created_at,
         p.expires_at
  FROM public.business_posts p
  JOIN public.businesses b ON b.id = p.business_id
  LEFT JOIN public.business_follows f ON f.business_id = b.id AND f.user_id = auth.uid()
  LEFT JOIN public.products pr ON pr.id = p.product_id AND pr.is_available
  LEFT JOIN public.campaigns c ON c.id = p.campaign_id AND c.status = 'active'
  WHERE p.kind = 'post'
    AND (p.expires_at IS NULL OR p.expires_at > now())
    AND b.status = 'active' AND b.listed_until > now()
    AND (p_before IS NULL OR p.created_at < p_before)
    AND (NOT p_only_following OR f.user_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE ub.blocker_id = auth.uid() AND ub.blocked_id = b.owner_user_id)
  ORDER BY p.created_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 40);
$$;
REVOKE ALL ON FUNCTION public.posts_feed(timestamptz, int, boolean) FROM public;
GRANT EXECUTE ON FUNCTION public.posts_feed(timestamptz, int, boolean) TO anon, authenticated;

-- ------------------------------------------------------------
-- 2. Borrado de archivos vencidos
-- ------------------------------------------------------------

/**
 * Videos vencidos (al momento) e historias vencidas hace más de 7 días
 * (como la 025): primero se encola el archivo, después se borra la fila.
 */
CREATE OR REPLACE FUNCTION public.cleanup_expired_media()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE n int := 0; m int;
BEGIN
  INSERT INTO public.storage_cleanup_queue (bucket, path, reason)
  SELECT 'business-media', public.storage_path_from_url(p.media_url, 'business-media'),
         CASE WHEN p.media_type = 'video' THEN 'video > 24 h' ELSE 'historia vencida' END
  FROM public.business_posts p
  WHERE ((p.media_type = 'video' AND p.expires_at < now())
         OR (p.kind = 'story' AND p.expires_at < now() - interval '7 days'))
    AND public.storage_path_from_url(p.media_url, 'business-media') IS NOT NULL
  ON CONFLICT (bucket, path) DO NOTHING;

  DELETE FROM public.business_posts p
  WHERE (p.media_type = 'video' AND p.expires_at < now())
     OR (p.kind = 'story' AND p.expires_at < now() - interval '7 days');
  GET DIAGNOSTICS m = ROW_COUNT; n := n + m;

  INSERT INTO public.storage_cleanup_queue (bucket, path, reason)
  SELECT 'plan-photos', public.storage_path_from_url(ph.photo_url, 'plan-photos'), 'video de plan > 24 h'
  FROM public.plan_photos ph
  WHERE ph.media_type = 'video' AND ph.expires_at < now()
    AND public.storage_path_from_url(ph.photo_url, 'plan-photos') IS NOT NULL
  ON CONFLICT (bucket, path) DO NOTHING;

  DELETE FROM public.plan_photos ph WHERE ph.media_type = 'video' AND ph.expires_at < now();
  GET DIAGNOSTICS m = ROW_COUNT; n := n + m;

  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.cleanup_expired_media() FROM public, anon, authenticated;

-- La de la 025 queda como alias: el cron viejo 'cleanup-stories' la sigue
-- llamando y ahora también encola los archivos.
CREATE OR REPLACE FUNCTION public.cleanup_expired_stories()
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.cleanup_expired_media(); $$;
REVOKE ALL ON FUNCTION public.cleanup_expired_stories() FROM public, anon, authenticated;

/** Le pide a la función cleanup-storage que borre lo encolado. */
CREATE OR REPLACE FUNCTION public.call_cleanup_storage()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_url text := public.push_endpoint_url();
  v_headers jsonb := public.push_request_headers();
BEGIN
  IF v_url IS NULL OR v_headers IS NULL THEN
    RAISE WARNING '[cleanup] falta edge_function_url o service_role_key en Vault';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.storage_cleanup_queue WHERE deleted_at IS NULL) THEN RETURN; END IF;
  -- edge_function_url apunta a send-push: la de limpieza vive al lado.
  PERFORM net.http_post(url := regexp_replace(v_url, '/send-push/?$', '/cleanup-storage'),
                        headers := v_headers, body := '{}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.call_cleanup_storage() FROM public, anon, authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-media') THEN
      PERFORM cron.unschedule('cleanup-media');
    END IF;
    PERFORM cron.schedule('cleanup-media', '*/15 * * * *',
      'select public.cleanup_expired_media(); select public.call_cleanup_storage();');
  END IF;
END;
$cron$;

-- ------------------------------------------------------------
-- 3. Errores de la app
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.client_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  message text NOT NULL,
  stack text,
  route text,
  user_agent text,
  app_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_client_errors_created ON public.client_errors(created_at DESC);
ALTER TABLE public.client_errors ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "client_errors_admin" ON public.client_errors;
CREATE POLICY "client_errors_admin" ON public.client_errors FOR SELECT
  USING (public.get_user_role() = 'admin');
REVOKE INSERT, UPDATE, DELETE ON public.client_errors FROM anon, authenticated;

/**
 * La app manda acá lo que se le rompe. Recorta todo y limita la cantidad:
 * un teléfono en un bucle de errores no puede llenar la tabla.
 */
CREATE OR REPLACE FUNCTION public.log_client_error(
  p_message text, p_stack text DEFAULT NULL, p_route text DEFAULT NULL,
  p_user_agent text DEFAULT NULL, p_app_version text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF COALESCE(trim(p_message), '') = '' THEN RETURN; END IF;
  -- Tope: 20 por usuario por hora; sin sesión, 300 por hora en total.
  IF auth.uid() IS NOT NULL THEN
    IF (SELECT count(*) FROM public.client_errors
        WHERE user_id = auth.uid() AND created_at > now() - interval '1 hour') >= 20 THEN RETURN; END IF;
  ELSIF (SELECT count(*) FROM public.client_errors
         WHERE user_id IS NULL AND created_at > now() - interval '1 hour') >= 300 THEN RETURN;
  END IF;
  INSERT INTO public.client_errors (user_id, message, stack, route, user_agent, app_version)
  VALUES (auth.uid(), left(p_message, 500), left(p_stack, 4000), left(p_route, 300),
          left(p_user_agent, 300), left(p_app_version, 50));
END;
$$;
REVOKE ALL ON FUNCTION public.log_client_error(text, text, text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.log_client_error(text, text, text, text, text) TO anon, authenticated;

/** Para el panel de admin: errores agrupados por mensaje en un período. */
CREATE OR REPLACE FUNCTION public.client_errors_summary(p_days int DEFAULT 7)
RETURNS TABLE (message text, total bigint, users bigint, last_at timestamptz, route text, stack text, user_agent text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF public.get_user_role() IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'Solo admin'; END IF;
  RETURN QUERY
  SELECT e.message, count(*), count(DISTINCT e.user_id), max(e.created_at),
         (array_agg(e.route ORDER BY e.created_at DESC))[1],
         (array_agg(e.stack ORDER BY e.created_at DESC))[1],
         (array_agg(e.user_agent ORDER BY e.created_at DESC))[1]
  FROM public.client_errors e
  WHERE e.created_at > now() - make_interval(days => LEAST(GREATEST(p_days, 1), 90))
  GROUP BY e.message
  ORDER BY max(e.created_at) DESC
  LIMIT 100;
END;
$$;
REVOKE ALL ON FUNCTION public.client_errors_summary(int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.client_errors_summary(int) TO authenticated;

-- Los errores viejos no sirven: se borran a los 30 días con la limpieza diaria.
CREATE OR REPLACE FUNCTION public.cleanup_client_errors()
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  WITH d AS (DELETE FROM public.client_errors WHERE created_at < now() - interval '30 days' RETURNING 1)
  SELECT count(*)::int FROM d;
$$;
REVOKE ALL ON FUNCTION public.cleanup_client_errors() FROM public, anon, authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-client-errors') THEN
      PERFORM cron.unschedule('cleanup-client-errors');
    END IF;
    PERFORM cron.schedule('cleanup-client-errors', '30 4 * * *', 'select public.cleanup_client_errors();');
  END IF;
END;
$cron$;

-- ------------------------------------------------------------
-- 4. Botón de arrepentimiento
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.withdrawal_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 120),
  email text NOT NULL CHECK (char_length(email) BETWEEN 5 AND 200 AND email LIKE '%@%'),
  -- Qué contrató: plan del negocio o Pintó Plus.
  subject text NOT NULL CHECK (subject IN ('business_plan', 'plus', 'other')),
  detail text CHECK (char_length(detail) <= 1000),
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'done', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
ALTER TABLE public.withdrawal_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "withdrawals_select" ON public.withdrawal_requests;
CREATE POLICY "withdrawals_select" ON public.withdrawal_requests FOR SELECT
  USING (user_id = auth.uid() OR public.get_user_role() = 'admin');
DROP POLICY IF EXISTS "withdrawals_admin_update" ON public.withdrawal_requests;
CREATE POLICY "withdrawals_admin_update" ON public.withdrawal_requests FOR UPDATE
  USING (public.get_user_role() = 'admin');
REVOKE INSERT, DELETE ON public.withdrawal_requests FROM anon, authenticated;

/** Pedido de arrepentimiento. Devuelve el número de trámite. */
CREATE OR REPLACE FUNCTION public.submit_withdrawal(
  p_full_name text, p_email text, p_subject text, p_detail text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_code text;
BEGIN
  IF p_subject NOT IN ('business_plan', 'plus', 'other') THEN RAISE EXCEPTION 'Elegí qué querés revocar'; END IF;
  IF char_length(trim(COALESCE(p_full_name, ''))) < 2 THEN RAISE EXCEPTION 'Escribí tu nombre'; END IF;
  IF COALESCE(p_email, '') NOT LIKE '%_@_%._%' THEN RAISE EXCEPTION 'Escribí un mail válido'; END IF;
  IF (SELECT count(*) FROM public.withdrawal_requests WHERE lower(email) = lower(trim(p_email))
      AND created_at > now() - interval '1 day') >= 3 THEN
    RAISE EXCEPTION 'Ya recibimos tus pedidos de hoy. Te vamos a responder por mail.';
  END IF;
  v_code := 'ARR-' || to_char(now() AT TIME ZONE 'America/Argentina/Catamarca', 'YYMMDD') || '-' ||
            (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (floor(random() * 32) + 1)::int, 1), '')
             FROM generate_series(1, 4));
  INSERT INTO public.withdrawal_requests (code, user_id, full_name, email, subject, detail)
  VALUES (v_code, auth.uid(), left(trim(p_full_name), 120), left(lower(trim(p_email)), 200),
          p_subject, NULLIF(left(trim(COALESCE(p_detail, '')), 1000), ''));

  -- Aviso a los admins para que no se pierda (el plazo legal corre).
  INSERT INTO public.notification_queue (user_id, title, body, route, data)
  SELECT p.id, '↩️ Pedido de arrepentimiento ' || v_code,
         left(trim(p_full_name), 60) || ' · ' || CASE p_subject WHEN 'plus' THEN 'Pintó Plus'
           WHEN 'business_plan' THEN 'plan de negocio' ELSE 'otro' END,
         '/admin', jsonb_build_object('type', 'withdrawal', 'code', v_code)
  FROM public.profiles p WHERE p.role = 'admin';
  RETURN v_code;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_withdrawal(text, text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.submit_withdrawal(text, text, text, text) TO anon, authenticated;
