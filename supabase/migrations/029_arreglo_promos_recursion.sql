-- ============================================================
-- PINTÓ — 029: las promos no cargaban ("infinite recursion")
--
-- La 024 agregó a campaigns_select "quien reservó sigue viendo la promo",
-- que lee reservations. Pero reservations_select ya leía campaigns (para
-- que el dueño vea las reservas de sus promos). Postgres detecta el círculo
-- y corta CUALQUIER consulta a campaigns con:
--   42P17 infinite recursion detected in policy for relation "campaigns"
-- La app no mostraba ninguna promo.
--
-- Arreglo: la pregunta "¿reservé esta promo?" pasa a una función SECURITY
-- DEFINER, que lee reservations sin pasar por sus políticas. Mismo permiso,
-- sin círculo.
--
-- Idempotente.
-- ============================================================

CREATE OR REPLACE FUNCTION public.user_reserved_campaign(p_campaign_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.reservations r
    WHERE r.campaign_id = p_campaign_id AND r.user_id = auth.uid()
  );
$$;
REVOKE ALL ON FUNCTION public.user_reserved_campaign(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.user_reserved_campaign(uuid) TO anon, authenticated;

DROP POLICY IF EXISTS "campaigns_select" ON public.campaigns;
CREATE POLICY "campaigns_select" ON public.campaigns FOR SELECT
  USING (
    (status = 'active' AND public.business_is_public(business_id))
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.owner_user_id = auth.uid())
    OR public.get_user_role() = 'admin'
    -- Quien reservó sigue viendo la promo de su reserva.
    OR public.user_reserved_campaign(id)
  );
