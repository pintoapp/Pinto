'use client';

import { useQuery } from '@tanstack/react-query';
import { supabase } from './supabase';

/**
 * Ofertas comerciales condicionadas.
 *
 * Antes las condiciones de una promo vivían en `price_text`, texto libre:
 * "45% off viniendo 3 o más hasta las 19". Nada de eso era interpretable,
 * así que la app no podía decir cuánta gente faltaba, ni validar la franja
 * horaria, ni calcular el descuento en el mostrador.
 *
 * Ahora las condiciones son columnas y la escalera de descuentos es una
 * tabla (`campaign_tiers`). La evaluación vive en la base
 * (`campaign_offer()`), no acá: es la única forma de que el check-in y lo
 * que ve el usuario no puedan discrepar.
 */

export type DiscountType = 'percent' | 'fixed' | 'free_item' | 'two_for_one';

export interface CampaignTier {
  id?: string;
  campaign_id?: string;
  min_people: number;
  discount_type: DiscountType;
  discount_value: number | null;
  label: string | null;
}

export interface CampaignOffer {
  ok: boolean;
  error?: string;
  reasons: string[];
  party_size: number;
  local_time: string;
  timezone: string;
  tier: {
    min_people: number;
    discount_type: DiscountType;
    discount_value: number | null;
    label: string;
  } | null;
  next_tier: {
    min_people: number;
    people_missing: number;
    label: string;
  } | null;
  slots_left: number | null;
}

export const DISCOUNT_TYPES: { value: DiscountType; label: string; needsValue: boolean; hint: string }[] = [
  { value: 'percent',     label: '% de descuento', needsValue: true,  hint: 'Ej: 45 → "45% OFF"' },
  { value: 'fixed',       label: 'Monto fijo',     needsValue: true,  hint: 'Ej: 1500 → "$1.500 OFF"' },
  { value: 'two_for_one', label: '2x1',            needsValue: false, hint: 'Llevan dos, pagan uno' },
  { value: 'free_item',   label: 'Producto gratis',needsValue: false, hint: 'Ej: un café, un envoltorio o un lavado de cortesía' },
];

export const WEEKDAYS = [
  { value: 0, short: 'D', label: 'Domingo' },
  { value: 1, short: 'L', label: 'Lunes' },
  { value: 2, short: 'M', label: 'Martes' },
  { value: 3, short: 'M', label: 'Miércoles' },
  { value: 4, short: 'J', label: 'Jueves' },
  { value: 5, short: 'V', label: 'Viernes' },
  { value: 6, short: 'S', label: 'Sábado' },
];

/** Misma lógica que tier_label() en SQL, para previsualizar sin ir al server. */
export function tierLabel(type: DiscountType, value: number | null): string {
  switch (type) {
    case 'percent':     return `${value ?? 0}% OFF`;
    case 'fixed':       return `$${(value ?? 0).toLocaleString('es-AR')} OFF`;
    case 'two_for_one': return '2x1';
    case 'free_item':   return 'Producto gratis';
    default:            return 'Beneficio';
  }
}

/** Resume las condiciones en una línea para mostrar en la ficha. */
export function describeConditions(c: {
  valid_weekdays?: number[] | null;
  valid_from_time?: string | null;
  valid_until_time?: string | null;
}): string[] {
  const out: string[] = [];

  if (c.valid_weekdays?.length && c.valid_weekdays.length < 7) {
    const dias = [...c.valid_weekdays].sort()
      .map(d => WEEKDAYS[d]?.label ?? '')
      .filter(Boolean);
    out.push(dias.length <= 2 ? dias.join(' y ') : `${dias.slice(0, -1).join(', ')} y ${dias.at(-1)}`);
  }

  const hhmm = (t?: string | null) => (t ? t.slice(0, 5) : null);
  const from = hhmm(c.valid_from_time);
  const until = hhmm(c.valid_until_time);
  if (from && until) out.push(`de ${from} a ${until}`);
  else if (until)    out.push(`hasta las ${until}`);
  else if (from)     out.push(`desde las ${from}`);

  return out;
}

/**
 * Evalúa la oferta en el servidor para un tamaño de grupo dado.
 * Se recalcula al cambiar el grupo: es lo que permite mostrar
 * "faltan 2 personas para el 45%".
 */
export function useCampaignOffer(campaignId: string | null | undefined, partySize: number) {
  return useQuery({
    queryKey: ['campaign_offer', campaignId, partySize],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_offer', {
        p_campaign_id: campaignId,
        p_party_size: partySize,
      });
      if (error) throw error;
      return data as CampaignOffer;
    },
    enabled: !!campaignId,
    staleTime: 60_000,
  });
}

/** Escalones de una promo, de menor a mayor. */
export function useCampaignTiers(campaignId: string | null | undefined) {
  return useQuery({
    queryKey: ['campaign_tiers', campaignId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_tiers')
        .select('*')
        .eq('campaign_id', campaignId)
        .order('min_people');
      if (error) throw error;
      return (data ?? []) as CampaignTier[];
    },
    enabled: !!campaignId,
  });
}

/**
 * Valida la escalera y las condiciones antes de mandarlas.
 *
 * La base vuelve a validar todo (validate_campaign_tiers en 023), pero acá
 * el error sale en castellano, al lado del campo y sin un viaje al server.
 * Antes se podían cargar dos escalones de "3 personas" y la promo se
 * publicaba igual, con el segundo insert fallando por UNIQUE y la campaña
 * quedando SIN beneficio.
 *
 * Devuelve el mensaje del primer problema, o null si está todo bien.
 */
export function validateOffer(o: {
  tiers: CampaignTier[];
  valid_weekdays: number[] | null;
  valid_from_time: string;
  valid_until_time: string;
  max_redemptions_total: string;
}): string | null {
  if (!o.tiers.length) return 'La promo necesita al menos un escalón de beneficio.';

  const seen = new Set<number>();
  for (const t of o.tiers) {
    if (!Number.isInteger(t.min_people) || t.min_people < 1) {
      return 'Cada escalón necesita una cantidad de personas (1 o más).';
    }
    if (seen.has(t.min_people)) {
      return `Hay dos escalones para ${t.min_people} ${t.min_people === 1 ? 'persona' : 'personas'}. Cada uno tiene que ser para una cantidad distinta.`;
    }
    seen.add(t.min_people);

    const needsValue = DISCOUNT_TYPES.find(d => d.value === t.discount_type)?.needsValue;
    if (needsValue && (t.discount_value == null || !(t.discount_value > 0))) {
      return `Falta el valor del descuento del escalón de ${t.min_people}.`;
    }
    if (t.discount_type === 'percent' && (t.discount_value ?? 0) > 100) {
      return 'Un descuento no puede ser de más del 100%.';
    }
  }

  // [] no es "ningún día": la base lo rechaza. Se manda null (= todos).
  if (o.valid_weekdays && o.valid_weekdays.length === 0) {
    return 'Elegí al menos un día en que aplique la promo.';
  }

  if (o.valid_from_time && o.valid_until_time && o.valid_from_time >= o.valid_until_time) {
    return 'La franja horaria tiene que terminar después de empezar.';
  }

  if (o.max_redemptions_total) {
    const n = Number(o.max_redemptions_total);
    if (!Number.isInteger(n) || n < 1) return 'El cupo total tiene que ser un número entero mayor a 0.';
  }

  return null;
}

/** La escalera como la esperan create_campaign_with_tiers / update_campaign_tiers. */
export function tiersPayload(tiers: CampaignTier[]) {
  return tiers.map(t => ({
    min_people: t.min_people,
    discount_type: t.discount_type,
    discount_value: DISCOUNT_TYPES.find(d => d.value === t.discount_type)?.needsValue
      ? t.discount_value
      : null,
  }));
}
