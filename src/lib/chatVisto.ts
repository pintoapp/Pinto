'use client';

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

/**
 * "Visto" del chat cliente ↔ negocio.
 *
 * Cada mensaje tiene is_read: lo marca el otro lado cuando abre la
 * conversación. Para mostrarle a quien escribe hasta dónde le leyeron
 * alcanza con la fecha del último mensaje propio que ya figura leído: todo
 * lo anterior también se leyó (se marcan de a tandas, nunca salteados).
 *
 * Va aparte del hilo porque el hilo se sondea de forma incremental (solo lo
 * nuevo) y nunca se enteraría de que un mensaje viejo pasó a leído.
 */
export function useVistoHasta(opts: {
  businessId: string | null | undefined;
  userId: string | null | undefined;
  /** Quién escribe los mensajes cuyo visto se quiere saber. */
  autor: 'user' | 'business';
}) {
  const { businessId, userId, autor } = opts;
  return useQuery({
    queryKey: ['chat_visto', businessId, userId, autor],
    queryFn: async () => {
      const { data, error } = await supabase.from('business_messages')
        .select('created_at')
        .eq('business_id', businessId!).eq('user_id', userId!)
        .eq('sender_role', autor).eq('is_read', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data?.created_at as string | undefined) ?? null;
    },
    enabled: !!businessId && !!userId,
    refetchInterval: 8000,
  });
}

/** ¿Este mensaje ya lo vio el otro? */
export const fueVisto = (createdAt: string, vistoHasta: string | null | undefined) =>
  !!vistoHasta && createdAt <= vistoHasta;
