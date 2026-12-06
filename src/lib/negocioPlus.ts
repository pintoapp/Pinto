'use client';

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

/**
 * Pintó Plus del lado del negocio (030): el beneficio fijo que el local le
 * da a los clientes Plus, cómo aplicarlo (tarjeta, reserva de promo o
 * pedido/reserva de mesa) y lo que esos clientes le dejaron.
 *
 * Lo comparten Ajustes, Validar reserva, la bandeja de pedidos, Resultados
 * y el panel.
 */

/** Columnas de 030 en businesses, mientras el tipo general no las tenga. */
export interface BusinessPlusCols {
  plus_perk?: string | null;
  plus_perk_value?: number | string | null;
}

/** Lo que devuelve redeem_plus_perk(). */
export interface PlusRedeemResult {
  ok: boolean;
  error?: string;
  user_name?: string;
  avatar_url?: string | null;
  perk?: string;
  value?: number | string;
  stamps?: {
    stamp_id: string;
    current: number;
    required: number;
    reward: string;
    added?: number;
    ready: boolean;
  } | null;
}

export type PlusRedeemArgs =
  | { p_code: string }
  | { p_reservation_id: string }
  | { p_request_id: string };

/**
 * Aplica el beneficio Plus. Nunca lanza: un fallo de red o de la base vuelve
 * como `{ ok: false, error }`, igual que los errores de negocio de la función
 * ("ya usó su beneficio Plus hoy").
 */
export async function redeemPlusPerk(args: PlusRedeemArgs): Promise<PlusRedeemResult> {
  try {
    const { data, error } = await supabase.rpc('redeem_plus_perk', args);
    if (error) return { ok: false, error: error.message || 'No se pudo aplicar el beneficio Plus' };
    return (data ?? { ok: false, error: 'No se pudo aplicar el beneficio Plus' }) as PlusRedeemResult;
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || 'No se pudo aplicar el beneficio Plus' };
  }
}

/** Prefijo del QR de la tarjeta Plus ("PLUS:XXXXXXXX"). */
export const PLUS_QR_PREFIX = 'PLUS:';

/** Alfabeto de my_plus_card(): sin I, O, 0 ni 1 (pero con L, que las reservas no usan). */
const PLUS_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
/** Alfabeto de gen_checkin_code() de las reservas (ver src/lib/qr.ts). */
const RESERVATION_CODE_RE = /^[2-9A-HJKMNP-Z]{8}$/;

/**
 * Qué es lo que leyó el lector o tipeó el mostrador.
 *
 * - `plus`: viene con "PLUS:" o tiene una letra que un código de reserva
 *   nunca tiene: va directo a redeem_plus_perk.
 * - `ambiguous`: 8 caracteres que pueden ser de una reserva o de una
 *   tarjeta Plus: se prueba primero como reserva y, si no existe, como Plus.
 * - `reservation`: viene con "PINTO:".
 */
export type ScannedCode =
  | { kind: 'plus'; code: string }
  | { kind: 'reservation'; code: string }
  | { kind: 'ambiguous'; code: string }
  | { kind: 'invalid' };

export function classifyScannedCode(raw: string): ScannedCode {
  const value = (raw ?? '').trim().toUpperCase();
  if (value.startsWith(PLUS_QR_PREFIX)) {
    const code = value.slice(PLUS_QR_PREFIX.length).trim();
    return PLUS_CODE_RE.test(code) ? { kind: 'plus', code } : { kind: 'invalid' };
  }
  if (value.startsWith('PINTO:')) {
    const code = value.slice('PINTO:'.length).trim();
    return RESERVATION_CODE_RE.test(code) ? { kind: 'reservation', code } : { kind: 'invalid' };
  }
  if (RESERVATION_CODE_RE.test(value)) return { kind: 'ambiguous', code: value };
  if (PLUS_CODE_RE.test(value)) return { kind: 'plus', code: value };
  return { kind: 'invalid' };
}

// ------------------------------------------------------------
// "Clientes Plus" en Resultados
// ------------------------------------------------------------

export interface PlusReport {
  plus_people: number;
  perk_uses: number;
  perk_value: number;
  plus_requests: number;
  plus_followers: number;
}

export function plusReportKey(bid: string | undefined, from: Date, to: Date) {
  return ['business_plus_report', bid, from.toISOString(), to.toISOString()] as const;
}

export function usePlusReport(bid: string | undefined, range: { from: Date; to: Date } | null) {
  return useQuery({
    queryKey: range ? plusReportKey(bid, range.from, range.to) : ['business_plus_report', bid, 'off'],
    queryFn: async (): Promise<PlusReport> => {
      const { data, error } = await supabase.rpc('business_plus_report', {
        p_business_id: bid!,
        p_from: range!.from.toISOString(),
        p_to: range!.to.toISOString(),
      });
      if (error) throw error;
      const raw = (data ?? {}) as Record<string, unknown>;
      const n = (k: keyof PlusReport) => Number(raw[k] ?? 0) || 0;
      return {
        plus_people: n('plus_people'),
        perk_uses: n('perk_uses'),
        perk_value: n('perk_value'),
        plus_requests: n('plus_requests'),
        plus_followers: n('plus_followers'),
      };
    },
    enabled: !!bid && !!range,
    staleTime: 5 * 60_000,
  });
}

/** El beneficio cargado, o null si el negocio no tiene (o falta 030). */
export function perkDe(business: BusinessPlusCols | null | undefined): { perk: string; value: number } | null {
  const perk = business?.plus_perk?.trim();
  if (!perk) return null;
  return { perk, value: Number(business?.plus_perk_value ?? 0) || 0 };
}
