'use client';

import { supabase } from '@/lib/supabase';

/**
 * Cobros de Pintó (Edge Function `checkout`): el plan mensual que pagan los
 * negocios y Pintó Plus. Los negocios no venden por la app: lo único que se
 * cobra acá es lo que se le paga a Pintó.
 */

/**
 * Llama a la Edge Function de pagos y devuelve el cuerpo, o lanza un Error
 * con el mensaje que armó el servidor.
 *
 * supabase-js envuelve las respuestas no-2xx en FunctionsHttpError y su
 * `message` es genérico ("Edge Function returned a non-2xx status code").
 * El texto útil viene en el cuerpo, que hay que leer aparte desde `error.context`.
 */
export async function iniciarCheckout<T = { url?: string; ok?: boolean }>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('checkout', { body });
  if (error) {
    let msg = 'No pudimos conectar con Mercado Pago. Probá de nuevo en un rato.';
    try {
      const ctx = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context;
      if (ctx && typeof ctx.json === 'function') {
        const j = await ctx.json();
        if (j?.error) msg = j.error;
      }
    } catch { /* el cuerpo no era JSON: queda el mensaje genérico */ }
    throw new Error(msg);
  }
  if (data && typeof data === 'object' && 'error' in data && (data as { error?: string }).error) {
    throw new Error((data as { error: string }).error);
  }
  return data as T;
}
