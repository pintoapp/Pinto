'use client';

import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

/**
 * Pedidos y reservas del lado del negocio (028), y "lo que Pintó te trajo".
 *
 * Lo comparten la barra inferior (globito de pendientes), el panel, la
 * bandeja de /negocio/pedidos, /negocio/resultados y Mi plan. Las claves de
 * react-query viven acá para que todos lean el mismo dato: si la bandeja
 * acepta un pedido, el globito de la barra baja en el acto.
 */

export type RequestKind = 'booking' | 'pickup';
export type RequestStatus = 'pending' | 'accepted' | 'rejected' | 'ready' | 'completed' | 'no_show' | 'cancelled';

export interface RequestItem {
  product_id: string;
  name: string;
  price: number;
  qty: number;
  line_total: number;
}

export interface BusinessRequest {
  id: string;
  business_id: string;
  user_id: string;
  kind: RequestKind;
  status: RequestStatus;
  code: string;
  party_size: number | null;
  for_at: string | null;
  items: RequestItem[] | null;
  total: number;
  notes: string | null;
  reply: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  completed_at: string | null;
  /** 030: quien pidió era cliente Pintó Plus al crearlo. Sin 030 no viene. */
  is_plus?: boolean;
  customer: { full_name: string | null; avatar_url: string | null } | null;
}

/**
 * Columnas de 028 en businesses. Van acá y no en src/types/database.ts
 * mientras el tipo general no las tenga, como hace ajustes con las de 025.
 */
export interface BusinessPedidosCols {
  accepts_bookings?: boolean;
  accepts_pickup?: boolean;
  avg_ticket?: number | string | null;
}

/** Todas las consultas de la bandeja cuelgan de esta clave. */
export const REQUESTS_KEY = ['business_requests'] as const;

export function pendingCountKey(bid: string | undefined) {
  return [...REQUESTS_KEY, 'pending_count', bid] as const;
}

/**
 * Cuántos pedidos y reservas esperan respuesta. Solo el número
 * (head: true): lo pide la barra inferior en todas las pantallas.
 *
 * Con `live` se suscribe a Realtime para que el globito aparezca sin
 * esperar al próximo refresco. Lo usa UN solo lugar a la vez (la barra);
 * el resto lee la misma clave de la caché.
 */
export function usePendingRequestsCount(bid: string | undefined, { live = false }: { live?: boolean } = {}) {
  const queryClient = useQueryClient();
  // Nombre de canal único por montaje: dos canales con el mismo nombre se
  // pisan y al sacar uno se cae el otro.
  const suffix = useRef(Math.random().toString(36).slice(2, 8));

  const q = useQuery({
    queryKey: pendingCountKey(bid),
    queryFn: async () => {
      const { count, error } = await supabase
        .from('business_requests')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', bid!)
        .eq('status', 'pending');
      if (error) {
        // Lo más probable: falta correr 028. Sin globito la app sigue andando.
        console.error('[pedidos] no se pudo contar los pendientes:', error.message);
        return 0;
      }
      return count ?? 0;
    },
    enabled: !!bid,
    staleTime: 15_000,
    // Por si el socket se cae (pasa con la pantalla apagada).
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (!live || !bid) return;
    const channel = supabase
      .channel(`breq-count-${bid}-${suffix.current}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_requests', filter: `business_id=eq.${bid}` },
        () => { void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY }); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [live, bid, queryClient]);

  return q.data ?? 0;
}

// ------------------------------------------------------------
// "Lo que Pintó te trajo"
// ------------------------------------------------------------

export interface ValueReport {
  people: number;
  new_people: number;
  returning_people: number;
  bookings: number;
  bookings_completed: number;
  booking_guests: number;
  no_shows: number;
  pickups: number;
  pickups_completed: number;
  pickup_revenue: number;
  promo_reservations: number;
  checkins: number;
  redemptions: number;
  new_followers: number;
  followers: number;
  chats: number;
  profile_views: number;
  promo_views: number;
  story_views: number;
  avg_ticket: number | null;
  estimated_revenue: number | null;
  plan_name: string | null;
  plan_price: number | null;
  cost_per_person: number | null;
}

const NUMS: (keyof ValueReport)[] = [
  'people', 'new_people', 'returning_people', 'bookings', 'bookings_completed', 'booking_guests', 'no_shows',
  'pickups', 'pickups_completed', 'pickup_revenue', 'promo_reservations', 'checkins', 'redemptions',
  'new_followers', 'followers', 'chats', 'profile_views', 'promo_views', 'story_views',
];
const NULLABLE: (keyof ValueReport)[] = ['avg_ticket', 'estimated_revenue', 'plan_price', 'cost_per_person'];

/** jsonb → números de verdad (numeric puede llegar como texto según el driver). */
function normalizar(raw: Record<string, unknown>): ValueReport {
  const out: Record<string, unknown> = { plan_name: (raw.plan_name as string | null) ?? null };
  for (const k of NUMS) out[k] = Number(raw[k] ?? 0) || 0;
  for (const k of NULLABLE) out[k] = raw[k] == null ? null : Number(raw[k]);
  return out as unknown as ValueReport;
}

export function valueReportKey(bid: string | undefined, from: Date, to: Date) {
  return ['business_value_report', bid, from.toISOString(), to.toISOString()] as const;
}

export function useValueReport(bid: string | undefined, range: { from: Date; to: Date } | null) {
  return useQuery({
    queryKey: range ? valueReportKey(bid, range.from, range.to) : ['business_value_report', bid, 'off'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_value_report', {
        p_business_id: bid!,
        p_from: range!.from.toISOString(),
        p_to: range!.to.toISOString(),
      });
      if (error) throw error;
      return normalizar((data ?? {}) as Record<string, unknown>);
    },
    enabled: !!bid && !!range,
    staleTime: 5 * 60_000,
  });
}

// ------------------------------------------------------------
// Períodos
// ------------------------------------------------------------

/**
 * "Ahora" redondeado a la hora siguiente. Si se usaba Date.now() tal cual,
 * cada render armaba una clave nueva y la consulta no paraba de repetirse.
 * Hacia adelante no hay datos, así que redondear para arriba no cambia nada.
 */
export function ahoraRedondeado(): Date {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

export function inicioDeMes(d = new Date(), mesesAtras = 0): Date {
  return new Date(d.getFullYear(), d.getMonth() - mesesAtras, 1);
}

function inicioDeDia(d: Date, diasAtras = 0): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - diasAtras);
}

/** Este mes hasta ahora: lo usan el panel, Mi plan y Resultados con la misma clave. */
export function rangoEsteMes(): { from: Date; to: Date } {
  return { from: inicioDeMes(), to: ahoraRedondeado() };
}

export function rangoUltimos(dias: number): { from: Date; to: Date } {
  return { from: inicioDeDia(new Date(), dias - 1), to: ahoraRedondeado() };
}

export type PeriodoId = 'mes' | 'mes_pasado' | '7d' | '30d';

export interface Periodo {
  id: PeriodoId;
  label: string;
  /** Cómo se nombra en una frase: "este mes", "en los últimos 7 días". */
  frase: string;
  actual: { from: Date; to: Date };
  anterior: { from: Date; to: Date };
  /** Con qué se compara, para el texto ("que el mes pasado a esta altura"). */
  contra: string;
  /** Si dura un mes: solo ahí tiene sentido dividir el precio mensual. */
  mensual: boolean;
}

export function periodos(): Periodo[] {
  const ahora = ahoraRedondeado();
  const mes = inicioDeMes();
  const mesPasado = inicioDeMes(new Date(), 1);
  const mesAntepasado = inicioDeMes(new Date(), 2);
  // Este mes contra el mes pasado hasta el mismo punto: comparar 5 días
  // contra un mes entero haría que todo mes empiece "bajando".
  const transcurrido = ahora.getTime() - mes.getTime();
  const finAnterior = new Date(Math.min(mesPasado.getTime() + transcurrido, mes.getTime()));

  const ultimos = (dias: number) => {
    const actual = rangoUltimos(dias);
    const largo = actual.to.getTime() - actual.from.getTime();
    return { actual, anterior: { from: new Date(actual.from.getTime() - largo), to: actual.from } };
  };
  const u7 = ultimos(7);
  const u30 = ultimos(30);

  return [
    { id: 'mes', label: 'Este mes', frase: 'este mes', actual: { from: mes, to: ahora }, anterior: { from: mesPasado, to: finAnterior }, contra: 'que el mes pasado a esta altura', mensual: true },
    { id: 'mes_pasado', label: 'Mes pasado', frase: 'el mes pasado', actual: { from: mesPasado, to: mes }, anterior: { from: mesAntepasado, to: mesPasado }, contra: 'que el mes anterior', mensual: true },
    { id: '7d', label: 'Últimos 7 días', frase: 'en los últimos 7 días', ...u7, contra: 'que los 7 días anteriores', mensual: false },
    { id: '30d', label: 'Últimos 30 días', frase: 'en los últimos 30 días', ...u30, contra: 'que los 30 días anteriores', mensual: true },
  ];
}

// ------------------------------------------------------------
// Formatos
// ------------------------------------------------------------

/** "Hoy 21:00", "Mañana 13:30", "sáb 12/12 21:00". */
export function cuandoCorto(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const hora = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const hoy = inicioDeDia(new Date());
  const dia = inicioDeDia(d);
  const diff = Math.round((dia.getTime() - hoy.getTime()) / 86_400_000);
  if (diff === 0) return `Hoy ${hora}`;
  if (diff === 1) return `Mañana ${hora}`;
  if (diff === -1) return `Ayer ${hora}`;
  const wd = d.toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '');
  return `${wd} ${d.getDate()}/${d.getMonth() + 1} ${hora}`;
}

/** Plata redondeada, sin centavos: "$12.500". Para titulares, no para tickets. */
export function plataRedonda(n: number): string {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(Math.round(n));
}

export function primerNombre(full: string | null | undefined, fallback = 'Cliente'): string {
  const n = (full ?? '').trim().split(/\s+/)[0];
  return n || fallback;
}
