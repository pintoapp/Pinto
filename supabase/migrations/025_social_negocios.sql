-- ============================================================
-- PINTÓ — 025: Lo que antes pasaba en Instagram y WhatsApp
--
--   - Seguir negocios.
--   - Publicaciones (quedan) e historias (24 h), con likes y "visto".
--   - Fotos en el chat con el negocio.
--   - Respuesta automática del negocio fuera de horario.
--
-- Todo lo publicado por un negocio respeta business_is_public(): si deja
-- de pagar y se oculta, sus publicaciones e historias desaparecen con él.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Seguir
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.business_follows (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  notify boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, business_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_business ON public.business_follows(business_id);

ALTER TABLE public.business_follows ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "follows_own" ON public.business_follows;
CREATE POLICY "follows_own" ON public.business_follows FOR ALL
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS followers_count int NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.update_followers_count()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.businesses SET followers_count = followers_count + 1 WHERE id = NEW.business_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.businesses SET followers_count = GREATEST(0, followers_count - 1) WHERE id = OLD.business_id;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS on_follow_count ON public.business_follows;
CREATE TRIGGER on_follow_count AFTER INSERT OR DELETE ON public.business_follows
  FOR EACH ROW EXECUTE FUNCTION public.update_followers_count();

-- followers_count no lo edita el dueño (protect_business_columns no lo cubre).
CREATE OR REPLACE FUNCTION public.protect_business_counters()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN RETURN NEW; END IF;
  NEW.followers_count := OLD.followers_count;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_business_protect_counters ON public.businesses;
CREATE TRIGGER on_business_protect_counters BEFORE UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.protect_business_counters();

-- ------------------------------------------------------------
-- 2. Publicaciones e historias
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.business_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'story')),
  media_url text NOT NULL CHECK (media_url ~ '^https://'),
  caption text CHECK (char_length(caption) <= 1000),
  -- Una publicación puede vender: "Pedí esto" / "Ver promo".
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL,
  likes_count int NOT NULL DEFAULT 0,
  views_count int NOT NULL DEFAULT 0,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_posts_business ON public.business_posts(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_recent ON public.business_posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_stories ON public.business_posts(expires_at) WHERE kind = 'story';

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
    NEW.expires_at := CASE WHEN NEW.kind = 'story' THEN now() + interval '24 hours' ELSE NULL END;
  ELSE
    NEW.kind := OLD.kind;
    NEW.expires_at := OLD.expires_at;
    NEW.created_at := OLD.created_at;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_post_prepare ON public.business_posts;
CREATE TRIGGER on_post_prepare BEFORE INSERT OR UPDATE ON public.business_posts
  FOR EACH ROW EXECUTE FUNCTION public.prepare_post();

ALTER TABLE public.business_posts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "posts_select" ON public.business_posts;
CREATE POLICY "posts_select" ON public.business_posts FOR SELECT
  USING (
    (public.business_is_public(business_id) AND (kind = 'post' OR expires_at > now()))
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
  );
DROP POLICY IF EXISTS "posts_owner" ON public.business_posts;
CREATE POLICY "posts_owner" ON public.business_posts FOR ALL
  USING (EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid()));
DROP POLICY IF EXISTS "posts_admin_delete" ON public.business_posts;
CREATE POLICY "posts_admin_delete" ON public.business_posts FOR DELETE
  USING (public.get_user_role() = 'admin');

-- Límite: 20 publicaciones/historias por día por negocio. El límite real
-- de 018 cuenta por columna de usuario; acá el actor es el negocio.
CREATE OR REPLACE FUNCTION public.enforce_post_rate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (SELECT count(*) FROM public.business_posts
      WHERE business_id = NEW.business_id AND created_at > now() - interval '1 day') >= 20 THEN
    RAISE EXCEPTION 'Llegaste a 20 publicaciones en el día. Probá mañana.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_post_rate ON public.business_posts;
CREATE TRIGGER on_post_rate BEFORE INSERT ON public.business_posts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_post_rate();

-- Aviso a seguidores: solo publicaciones (no historias) y como mucho una
-- vez cada 12 h por negocio. Más que eso es spam y la gente apaga los avisos.
ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS last_followers_push_at timestamptz;

CREATE OR REPLACE FUNCTION public.notify_followers_on_post()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_biz public.businesses;
BEGIN
  IF NEW.kind <> 'post' THEN RETURN NEW; END IF;
  SELECT * INTO v_biz FROM public.businesses WHERE id = NEW.business_id;
  IF v_biz.last_followers_push_at > now() - interval '12 hours'
     OR NOT public.business_is_public(NEW.business_id) THEN
    RETURN NEW;
  END IF;
  UPDATE public.businesses SET last_followers_push_at = now() WHERE id = NEW.business_id;

  INSERT INTO public.notification_queue (user_id, title, body, route, data)
  SELECT f.user_id, v_biz.name, COALESCE(NULLIF(left(NEW.caption, 140), ''), 'Publicó algo nuevo'),
         '/local?id=' || NEW.business_id,
         jsonb_build_object('type', 'business_post', 'businessId', NEW.business_id, 'image', NEW.media_url)
  FROM public.business_follows f
  WHERE f.business_id = NEW.business_id AND f.notify
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub
                    WHERE ub.blocker_id = f.user_id AND ub.blocked_id = v_biz.owner_user_id)
  LIMIT 5000;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_post_notify ON public.business_posts;
CREATE TRIGGER on_post_notify AFTER INSERT ON public.business_posts
  FOR EACH ROW EXECUTE FUNCTION public.notify_followers_on_post();

-- Likes
CREATE TABLE IF NOT EXISTS public.post_likes (
  post_id uuid NOT NULL REFERENCES public.business_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
ALTER TABLE public.post_likes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "likes_own" ON public.post_likes;
CREATE POLICY "likes_own" ON public.post_likes FOR ALL
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Historias vistas (el anillo de color se apaga cuando ya las viste)
CREATE TABLE IF NOT EXISTS public.story_views (
  post_id uuid NOT NULL REFERENCES public.business_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
ALTER TABLE public.story_views ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "story_views_own" ON public.story_views;
CREATE POLICY "story_views_own" ON public.story_views FOR ALL
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.update_post_counters()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'post_likes' THEN
    UPDATE public.business_posts
    SET likes_count = GREATEST(0, likes_count + CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE -1 END)
    WHERE id = COALESCE(NEW.post_id, OLD.post_id);
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE public.business_posts SET views_count = views_count + 1 WHERE id = NEW.post_id;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS on_like_count ON public.post_likes;
CREATE TRIGGER on_like_count AFTER INSERT OR DELETE ON public.post_likes
  FOR EACH ROW EXECUTE FUNCTION public.update_post_counters();
DROP TRIGGER IF EXISTS on_story_view_count ON public.story_views;
CREATE TRIGGER on_story_view_count AFTER INSERT ON public.story_views
  FOR EACH ROW EXECUTE FUNCTION public.update_post_counters();

-- ------------------------------------------------------------
-- 3. Lecturas armadas (una consulta por pantalla, no N)
-- ------------------------------------------------------------

/**
 * Barra de historias de la portada: negocios con historias activas,
 * primero los que seguís y los que tienen historias sin ver.
 */
CREATE OR REPLACE FUNCTION public.stories_bar(p_limit int DEFAULT 30)
RETURNS TABLE (
  business_id uuid, name text, logo_url text, is_verified boolean,
  stories jsonb, all_seen boolean, following boolean, latest_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH s AS (
    SELECT p.*, (v.user_id IS NOT NULL) AS seen
    FROM public.business_posts p
    LEFT JOIN public.story_views v ON v.post_id = p.id AND v.user_id = auth.uid()
    WHERE p.kind = 'story' AND p.expires_at > now() AND public.business_is_public(p.business_id)
  )
  SELECT b.id, b.name, b.logo_url, b.is_verified,
         jsonb_agg(jsonb_build_object(
           'id', s.id, 'media_url', s.media_url, 'caption', s.caption, 'created_at', s.created_at,
           'product_id', s.product_id, 'campaign_id', s.campaign_id, 'seen', s.seen) ORDER BY s.created_at),
         bool_and(s.seen),
         EXISTS (SELECT 1 FROM public.business_follows f WHERE f.business_id = b.id AND f.user_id = auth.uid()),
         max(s.created_at)
  FROM s JOIN public.businesses b ON b.id = s.business_id
  WHERE NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE ub.blocker_id = auth.uid() AND ub.blocked_id = b.owner_user_id)
  GROUP BY b.id
  ORDER BY 7 DESC, 6 ASC, 8 DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 60);
$$;
REVOKE ALL ON FUNCTION public.stories_bar(int) FROM public;
GRANT EXECUTE ON FUNCTION public.stories_bar(int) TO anon, authenticated;

/**
 * Feed de publicaciones: de los negocios que seguís, y si no seguís a
 * nadie (o se acabaron), las más recientes de todos. Paginado por fecha.
 */
CREATE OR REPLACE FUNCTION public.posts_feed(p_before timestamptz DEFAULT NULL, p_limit int DEFAULT 15, p_only_following boolean DEFAULT false)
RETURNS TABLE (
  id uuid, business_id uuid, business_name text, logo_url text, is_verified boolean,
  media_url text, caption text, product_id uuid, product_name text, product_price numeric,
  campaign_id uuid, campaign_title text, likes_count int, liked boolean, following boolean, created_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.id, b.id, b.name, b.logo_url, b.is_verified,
         p.media_url, p.caption, p.product_id, pr.name, pr.price,
         p.campaign_id, c.title, p.likes_count,
         EXISTS (SELECT 1 FROM public.post_likes l WHERE l.post_id = p.id AND l.user_id = auth.uid()),
         f.user_id IS NOT NULL,
         p.created_at
  FROM public.business_posts p
  JOIN public.businesses b ON b.id = p.business_id
  LEFT JOIN public.business_follows f ON f.business_id = b.id AND f.user_id = auth.uid()
  LEFT JOIN public.products pr ON pr.id = p.product_id AND pr.is_available
  LEFT JOIN public.campaigns c ON c.id = p.campaign_id AND c.status = 'active'
  WHERE p.kind = 'post'
    AND b.status = 'active' AND b.listed_until > now()
    AND (p_before IS NULL OR p.created_at < p_before)
    AND (NOT p_only_following OR f.user_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE ub.blocker_id = auth.uid() AND ub.blocked_id = b.owner_user_id)
  ORDER BY p.created_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 40);
$$;
REVOKE ALL ON FUNCTION public.posts_feed(timestamptz, int, boolean) FROM public;
GRANT EXECUTE ON FUNCTION public.posts_feed(timestamptz, int, boolean) TO anon, authenticated;

/** Perfil público de un negocio: lo que se ve al entrar a su página. */
CREATE OR REPLACE FUNCTION public.business_profile(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'followers', b.followers_count,
    'posts', (SELECT count(*) FROM public.business_posts p WHERE p.business_id = b.id AND p.kind = 'post'),
    'products', (SELECT count(*) FROM public.products pr WHERE pr.business_id = b.id AND pr.is_available),
    'following', EXISTS (SELECT 1 FROM public.business_follows f WHERE f.business_id = b.id AND f.user_id = auth.uid()),
    'accepts_orders', EXISTS (SELECT 1 FROM public.mp_accounts m WHERE m.business_id = b.id),
    'is_public', b.status = 'active' AND b.listed_until > now()
  )
  FROM public.businesses b
  WHERE b.id = p_business_id
    AND ((b.status = 'active' AND b.listed_until > now()) OR b.owner_user_id = auth.uid()
         OR public.has_history_with_business(b.id) OR public.get_user_role() = 'admin');
$$;
REVOKE ALL ON FUNCTION public.business_profile(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.business_profile(uuid) TO anon, authenticated;

/** Estadísticas de una historia o publicación para su dueño. */
CREATE OR REPLACE FUNCTION public.post_stats(p_post_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('views', p.views_count, 'likes', p.likes_count)
  FROM public.business_posts p JOIN public.businesses b ON b.id = p.business_id
  WHERE p.id = p_post_id AND b.owner_user_id = auth.uid();
$$;
REVOKE ALL ON FUNCTION public.post_stats(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.post_stats(uuid) TO authenticated;

-- ------------------------------------------------------------
-- 4. Chat con el negocio: fotos y respuesta automática
-- ------------------------------------------------------------

ALTER TABLE public.business_messages ADD COLUMN IF NOT EXISTS image_url text
  CHECK (image_url IS NULL OR image_url ~ '^https://');
ALTER TABLE public.business_messages ALTER COLUMN message DROP NOT NULL;
ALTER TABLE public.business_messages DROP CONSTRAINT IF EXISTS business_messages_has_content;
ALTER TABLE public.business_messages ADD CONSTRAINT business_messages_has_content
  CHECK (COALESCE(char_length(message), 0) > 0 OR image_url IS NOT NULL) NOT VALID;

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS auto_reply text CHECK (char_length(auto_reply) <= 300),
  ADD COLUMN IF NOT EXISTS auto_reply_enabled boolean NOT NULL DEFAULT false;

/**
 * Respuesta automática: si el negocio la activó, al PRIMER mensaje de un
 * cliente en las últimas 12 h le contesta solo. Es lo que el comercio hacía
 * con WhatsApp Business ("¡Hola! Ya te respondemos").
 */
CREATE OR REPLACE FUNCTION public.business_auto_reply()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_text text;
BEGIN
  IF NEW.sender_role <> 'user' THEN RETURN NEW; END IF;
  SELECT b.auto_reply INTO v_text FROM public.businesses b
  WHERE b.id = NEW.business_id AND b.auto_reply_enabled AND COALESCE(b.auto_reply, '') <> '';
  IF v_text IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.business_messages m
             WHERE m.business_id = NEW.business_id AND m.user_id = NEW.user_id
               AND m.id <> NEW.id AND m.created_at > now() - interval '12 hours') THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.business_messages (business_id, user_id, sender_role, message, is_read)
  VALUES (NEW.business_id, NEW.user_id, 'business', v_text, false);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_business_message_auto_reply ON public.business_messages;
CREATE TRIGGER on_business_message_auto_reply AFTER INSERT ON public.business_messages
  FOR EACH ROW EXECUTE FUNCTION public.business_auto_reply();

-- ------------------------------------------------------------
-- 5. Storage: fotos del negocio (posts, historias, productos, chat)
--
-- Carpeta = id del negocio; solo su dueño sube y borra ahí.
-- Las fotos que manda un cliente por chat van a chat-media/<user_id>/.
-- ------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('business-media', 'business-media', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('chat-media', 'chat-media', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "business_media_read" ON storage.objects;
CREATE POLICY "business_media_read" ON storage.objects FOR SELECT
  USING (bucket_id IN ('business-media', 'chat-media'));

DROP POLICY IF EXISTS "business_media_insert" ON storage.objects;
CREATE POLICY "business_media_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'business-media'
    AND EXISTS (SELECT 1 FROM public.businesses b
                WHERE b.id::text = (storage.foldername(name))[1] AND b.owner_user_id = auth.uid())
  );
DROP POLICY IF EXISTS "business_media_delete" ON storage.objects;
CREATE POLICY "business_media_delete" ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'business-media'
    AND EXISTS (SELECT 1 FROM public.businesses b
                WHERE b.id::text = (storage.foldername(name))[1] AND b.owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS "chat_media_insert" ON storage.objects;
CREATE POLICY "chat_media_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'chat-media' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "chat_media_delete" ON storage.objects;
CREATE POLICY "chat_media_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'chat-media' AND (storage.foldername(name))[1] = auth.uid()::text);

-- ------------------------------------------------------------
-- 6. Limpieza: historias vencidas hace más de 7 días se borran
-- (las fotos las barre cleanup-storage por la cola de 015).
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cleanup_expired_stories()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE n int;
BEGIN
  WITH d AS (
    DELETE FROM public.business_posts
    WHERE kind = 'story' AND expires_at < now() - interval '7 days'
    RETURNING media_url)
  SELECT count(*) INTO n FROM d;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.cleanup_expired_stories() FROM public, anon, authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-stories') THEN
      PERFORM cron.unschedule('cleanup-stories');
    END IF;
    PERFORM cron.schedule('cleanup-stories', '20 4 * * *', 'select public.cleanup_expired_stories();');
  END IF;
END;
$cron$;
