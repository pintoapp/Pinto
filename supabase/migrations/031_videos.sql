-- ============================================================
-- PINTÓ — 031: videos en publicaciones, historias y fotos de planes
--
-- La app ahora abre la cámara como Instagram: foto con un toque, video
-- manteniendo apretado, y la galería al costado. Los videos van en:
--   - publicaciones e historias de los negocios (business_posts)
--   - los momentos de un plan (plan_photos)
-- El chat, el logo, el avatar y los productos siguen siendo solo fotos.
--
-- Los videos los graba el teléfono (MP4 en casi todos; WebM en algunos
-- Android viejos) y la app los corta a 30 s (historias 15 s). Tope 30 MB.
--
-- Idempotente.
-- ============================================================

ALTER TABLE public.business_posts
  ADD COLUMN IF NOT EXISTS media_type text NOT NULL DEFAULT 'image';
ALTER TABLE public.plan_photos
  ADD COLUMN IF NOT EXISTS media_type text NOT NULL DEFAULT 'image';

DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_posts_media_type_check') THEN
    ALTER TABLE public.business_posts ADD CONSTRAINT business_posts_media_type_check
      CHECK (media_type IN ('image', 'video'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_photos_media_type_check') THEN
    ALTER TABLE public.plan_photos ADD CONSTRAINT plan_photos_media_type_check
      CHECK (media_type IN ('image', 'video'));
  END IF;
END;
$c$;

-- Buckets: se suman los formatos de video y el tope sube a 30 MB.
-- (El plan gratis de Supabase deja subir hasta 50 MB por archivo.)
UPDATE storage.buckets
SET file_size_limit = 31457280,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp',
                               'video/mp4', 'video/webm', 'video/quicktime']
WHERE id IN ('business-media', 'plan-photos');
