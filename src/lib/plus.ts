'use client';

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';

/**
 * Pintó Plus del lado de las personas (030): el club de beneficios.
 *
 * Lo comparten /plus, la página del local, la de la promo y el perfil. Las
 * claves de react-query son las mismas en todos lados para que, al volver de
 * pagar, invalidar `plus_program` / `my_plus_card` / `my_plus_summary`
 * refresque todas las pantallas a la vez.
 */

/** Lo que devuelve plus_program(). Se puede pedir sin sesión. */
export interface PlusProgram {
  launched: boolean;
  businesses_with_perk: number;
  min_businesses: number;
  early_minutes: number;
  trial_days: number;
  price: number;
  on_waitlist: boolean;
  is_plus: boolean;
}

/** Lo que devuelve my_plus_card(): null si no soy Plus. */
export interface PlusCard {
  code: string;
  qr: string;
  until: string | null;
}

export interface PlusUse {
  created_at: string;
  perk: string;
  value: number;
  business_name: string;
  business_id: string;
}

/** Lo que devuelve my_plus_summary(). */
export interface PlusSummary {
  is_plus: boolean;
  /** Primera suscripción que llegó a autorizarse. Si no es null, ya tuvo Plus (no hay prueba gratis). */
  since: string | null;
  month_perk_savings: number;
  month_perk_uses: number;
  month_promo_savings: number;
  total_perk_savings: number;
  recent: PlusUse[];
  price: number;
}

export interface PlusBusiness {
  id: string;
  name: string;
  slug: string | null;
  logo_url: string | null;
  plus_perk: string;
  plus_perk_value: number;
}

/** Columnas de 030 en businesses y campaigns, mientras los tipos generales no las tengan. */
export interface ConBeneficioPlus {
  plus_perk?: string | null;
  plus_perk_value?: number | string | null;
}

const num = (v: unknown) => (v == null ? 0 : Number(v) || 0);

export function usePlusProgram() {
  const { user, loading } = useAuth();
  return useQuery({
    queryKey: ['plus_program', user?.id ?? 'anon'],
    queryFn: async () => {
      const d = (await sb(supabase.rpc('plus_program'))) as PlusProgram | null;
      if (!d) return null;
      return {
        ...d,
        businesses_with_perk: num(d.businesses_with_perk),
        min_businesses: num(d.min_businesses),
        early_minutes: num(d.early_minutes),
        trial_days: num(d.trial_days),
        price: num(d.price),
      } satisfies PlusProgram;
    },
    // Esperar a la sesión: sin ella on_waitlist / is_plus vendrían en false.
    enabled: !loading,
    staleTime: 5 * 60_000,
  });
}

export function useMyPlusCard(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['my_plus_card', user?.id],
    queryFn: async () => (await sb(supabase.rpc('my_plus_card'))) as PlusCard | null,
    enabled: !!user && enabled,
    staleTime: 10 * 60_000,
  });
}

export function useMyPlusSummary(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['my_plus_summary', user?.id],
    queryFn: async () => {
      const d = (await sb(supabase.rpc('my_plus_summary'))) as PlusSummary | null;
      if (!d) return null;
      return {
        ...d,
        month_perk_savings: num(d.month_perk_savings),
        month_perk_uses: num(d.month_perk_uses),
        month_promo_savings: num(d.month_promo_savings),
        total_perk_savings: num(d.total_perk_savings),
        price: num(d.price),
        recent: (d.recent ?? []).map(r => ({ ...r, value: num(r.value) })),
      } satisfies PlusSummary;
    },
    enabled: !!user && enabled,
    staleTime: 60_000,
  });
}

export function usePlusBusinesses(enabled = true, limit = 100) {
  return useQuery({
    queryKey: ['plus_businesses', limit],
    queryFn: async () => (((await sb(supabase.rpc('plus_businesses', { p_limit: limit }))) ?? []) as PlusBusiness[])
      .map(b => ({ ...b, plus_perk_value: num(b.plus_perk_value) })),
    enabled,
    staleTime: 10 * 60_000,
  });
}

/** Ahorro del mes: beneficios usados + estimado de promos canjeadas. */
export function ahorroDelMes(s: PlusSummary | null | undefined): number {
  return s ? s.month_perk_savings + s.month_promo_savings : 0;
}

/** "2 h", "90 min" → "1 h 30 min", "45 min". */
export function formatoMinutos(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * "hoy 21:30", "mañana 09:00" o "vie 14 21:30". La ventaja de Plus es de
 * 24 h como mucho, así que casi siempre es hoy o mañana.
 */
export function cuandoAbre(iso: string, ahora = new Date()): string {
  const d = new Date(iso);
  const hora = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const mismoDia = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (mismoDia(d, ahora)) return `hoy ${hora}`;
  const manana = new Date(ahora);
  manana.setDate(manana.getDate() + 1);
  if (mismoDia(d, manana)) return `mañana ${hora}`;
  return `${d.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric' })} ${hora}`;
}

/** ¿El insert falló por la policy de reservas (promo todavía solo para Plus)? */
export function esErrorSoloPlus(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | null;
  return err?.code === '42501' || /row-level security/i.test(err?.message ?? '');
}
