-- ============================================================
-- PINTÓ — 032: el muro y las historias dicen si es foto o video
--
-- posts_feed() y stories_bar() (025) no devolvían media_type (031), y la
-- app tenía que adivinarlo por la extensión del archivo. Mismas funciones,
-- con media_type. posts_feed cambia lo que devuelve: hay que borrarla y
-- crearla de nuevo.
--
-- Idempotente. Requiere la 031.
-- ============================================================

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
           'id', s.id, 'media_url', s.media_url, 'media_type', s.media_type, 'caption', s.caption, 'created_at', s.created_at,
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

DROP FUNCTION IF EXISTS public.posts_feed(timestamptz, int, boolean);
CREATE OR REPLACE FUNCTION public.posts_feed(p_before timestamptz DEFAULT NULL, p_limit int DEFAULT 15, p_only_following boolean DEFAULT false)
RETURNS TABLE (
  id uuid, business_id uuid, business_name text, logo_url text, is_verified boolean,
  media_url text, media_type text, caption text, product_id uuid, product_name text, product_price numeric,
  campaign_id uuid, campaign_title text, likes_count int, liked boolean, following boolean, created_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.id, b.id, b.name, b.logo_url, b.is_verified,
         p.media_url, p.media_type, p.caption, p.product_id, pr.name, pr.price,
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
