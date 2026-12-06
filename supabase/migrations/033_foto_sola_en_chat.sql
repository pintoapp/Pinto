-- ============================================================
-- PINTÓ — 033: mandar una foto sola por el chat fallaba
--
-- Desde la 025 un mensaje puede ser solo una foto (message NULL, image_url
-- con la foto). El aviso al otro lado usaba NEW.message como texto, y
-- notification_queue.body es NOT NULL: la foto no se mandaba y la app
-- mostraba "null value in column body of relation notification_queue".
-- Ahora el aviso dice "📷 Te mandó una foto". El resto es la de la 013.
--
-- Idempotente.
-- ============================================================

CREATE OR REPLACE FUNCTION public.notify_on_business_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  biz_owner uuid;
  biz_name  text;
  sender_name text;
BEGIN
  SELECT b.owner_user_id, b.name INTO biz_owner, biz_name
  FROM public.businesses b WHERE b.id = NEW.business_id;

  IF NEW.sender_role = 'user' THEN
    SELECT p.full_name INTO sender_name FROM public.profiles p WHERE p.id = NEW.user_id;
    PERFORM public.enqueue_notification(
      biz_owner,
      COALESCE(NULLIF(sender_name, ''), 'Nuevo mensaje'),
      COALESCE(NULLIF(trim(NEW.message), ''), '📷 Te mandó una foto'),
      -- Abre directamente la conversación con ese cliente
      '/negocio/mensajes?user=' || NEW.user_id,
      jsonb_build_object(
        'type', 'business_message',
        'businessId', NEW.business_id,
        'userId', NEW.user_id)
    );
  ELSE
    PERFORM public.enqueue_notification(
      NEW.user_id,
      COALESCE(NULLIF(biz_name, ''), 'Respuesta del negocio'),
      COALESCE(NULLIF(trim(NEW.message), ''), '📷 Te mandó una foto'),
      -- Abre directamente la conversación con ese negocio
      '/mensajes?id=' || NEW.business_id,
      jsonb_build_object(
        'type', 'business_reply',
        'businessId', NEW.business_id)
    );
  END IF;
  RETURN NEW;
END;
$$;
