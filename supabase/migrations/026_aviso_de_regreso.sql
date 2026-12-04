-- ============================================================
-- PINTÓ — 026: "¡Volvió X a Pintó!"
--
-- Cuando un negocio que estuvo oculto (por no pagar) vuelve a aparecer, se
-- les avisa a quienes lo conocían: sus seguidores y la gente que alguna vez
-- le compró o hizo check-in. Un negocio que vuelve es la mejor excusa para
-- que la gente vuelva.
--
-- Reglas para que no sea spam:
--   - Solo si estuvo oculto 7 días o más. Una tarjeta rechazada que se
--     arregla en dos días no la notó nadie: no hay nada que anunciar.
--   - Como mucho un aviso de regreso cada 30 días por negocio.
--   - No a quien bloqueó al dueño, ni a quien apagó los avisos de ese
--     negocio (business_follows.notify = false).
--
-- Reemplaza sync_business_listing() de la 024 agregando el aviso; el
-- cálculo de visibilidad es el mismo.
-- ============================================================

ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS comeback_notified_at timestamptz;

CREATE OR REPLACE FUNCTION public.comeback_min_hidden() RETURNS interval
LANGUAGE sql IMMUTABLE AS $$ SELECT interval '7 days' $$;

/** Avisa el regreso. Devuelve a cuántas personas. */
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
    SELECT o.user_id FROM public.orders o
    WHERE o.business_id = p_business_id AND o.status IN ('paid', 'accepted', 'ready', 'delivered')
    UNION
    SELECT c.user_id FROM public.checkins c WHERE c.business_id = p_business_id
  ), destinatarios AS (
    SELECT g.user_id FROM gente g
    WHERE g.user_id <> v_biz.owner_user_id
      -- Quien siguió y después apagó los avisos de este negocio, no.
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

CREATE OR REPLACE FUNCTION public.sync_business_listing(p_business_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_paid_until timestamptz;
  v_trial timestamptz;
  v_until timestamptz;
  v_old timestamptz;
BEGIN
  SELECT max(CASE WHEN s.ends_at IS NULL AND s.status = 'active' THEN 'infinity'::timestamptz
                  ELSE s.ends_at END)
  INTO v_paid_until
  FROM public.business_subscriptions s
  JOIN public.pricing_plans p ON p.id = s.plan_id
  WHERE s.business_id = p_business_id AND p.price_monthly > 0
    AND s.status IN ('active', 'cancelled', 'paused');

  SELECT trial_ends_at, listed_until INTO v_trial, v_old FROM public.businesses WHERE id = p_business_id;

  v_until := GREATEST(COALESCE(v_trial, '-infinity'), COALESCE(v_paid_until + public.listing_grace(), '-infinity'));
  IF v_until = '-infinity' THEN v_until := now(); END IF;

  UPDATE public.businesses
  SET listed_until = v_until,
      listing_warned_at = CASE WHEN v_until > COALESCE(listed_until, now()) THEN NULL ELSE listing_warned_at END
  WHERE id = p_business_id AND listed_until IS DISTINCT FROM v_until;

  -- Estaba oculto hace rato y ahora vuelve a mostrarse.
  IF v_until > now() AND v_old IS NOT NULL AND v_old < now() - public.comeback_min_hidden() THEN
    PERFORM public.notify_business_comeback(p_business_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_business_listing(uuid) FROM public, anon, authenticated;
