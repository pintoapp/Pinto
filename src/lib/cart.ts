'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { supabase } from '@/lib/supabase';

/**
 * Carrito, uno por negocio, en localStorage.
 *
 * Por qué local y no en la base: el carrito es borrador puro. Nadie más lo
 * lee, y guardarlo en el servidor sería un insert por cada "+". Los precios
 * que se guardan acá son SOLO para mostrar: la Edge Function `checkout`
 * vuelve a leer cada producto y cobra lo que dice la base, así que un
 * carrito viejo o manipulado no puede pagar de menos.
 *
 * Por qué uno por negocio: un pedido es de un solo local (lo retirás en un
 * mostrador). Mezclar productos de dos negocios en un mismo carrito obliga a
 * partir el pago después, que es justo lo que no se entiende en el celular.
 *
 * localStorage puede no existir o tirar (modo incógnito de Safari, storage
 * bloqueado): todo pasa por try/catch y en el peor caso el carrito vive
 * mientras la pestaña esté abierta.
 */

export type CartItem = {
  product_id: string;
  name: string;
  price: number;
  qty: number;
  image_url?: string | null;
};

type CartData = { items: CartItem[]; updated_at: number };

const PREFIJO = 'pinto:carrito:';
const MAX_QTY = 99;
// Un carrito olvidado tres días ya no refleja la carta: precios y stock
// cambian. Mejor arrancar de cero que pagar algo que no se quería.
const VENCE_MS = 3 * 24 * 60 * 60 * 1000;

// Respaldo en memoria cuando localStorage no anda: si no, el "+" no haría
// nada en un navegador con storage bloqueado.
const memoria = new Map<string, string>();

function clave(businessId: string) {
  return `${PREFIJO}${businessId}`;
}

function leerCrudo(businessId: string): string | null {
  try {
    return window.localStorage.getItem(clave(businessId));
  } catch {
    return memoria.get(clave(businessId)) ?? null;
  }
}

function parsear(raw: string | null): CartItem[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as CartData;
    if (!data || !Array.isArray(data.items)) return [];
    if (Date.now() - (data.updated_at ?? 0) > VENCE_MS) return [];
    // Lo que viene de storage es entrada no confiable: se filtra lo que no
    // tenga la forma esperada en vez de romper la pantalla.
    return data.items.filter(i =>
      i && typeof i.product_id === 'string' && typeof i.name === 'string'
      && Number.isFinite(i.price) && Number.isInteger(i.qty) && i.qty > 0);
  } catch {
    return [];
  }
}

// Los cambios en la MISMA pestaña no disparan el evento `storage` (solo
// llega a las otras), así que se avisa a mano a los suscriptores locales.
const oyentes = new Set<() => void>();
function avisar() { oyentes.forEach(fn => fn()); }

function escribir(businessId: string, items: CartItem[]) {
  const k = clave(businessId);
  try {
    if (items.length === 0) window.localStorage.removeItem(k);
    else window.localStorage.setItem(k, JSON.stringify({ items, updated_at: Date.now() } satisfies CartData));
  } catch {
    if (items.length === 0) memoria.delete(k);
    else memoria.set(k, JSON.stringify({ items, updated_at: Date.now() }));
  }
  avisar();
}

function suscribir(fn: () => void) {
  oyentes.add(fn);
  // Otra pestaña (o la PWA y el navegador a la vez) tocó el carrito.
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIJO)) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    oyentes.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** Vacía el carrito de un negocio desde fuera de React (p. ej. al confirmarse el pago). */
export function vaciarCarrito(businessId: string) {
  if (typeof window === 'undefined') return;
  escribir(businessId, []);
}

export function useCart(businessId: string | null | undefined) {
  // El snapshot es el string crudo: dos lecturas iguales son `===`, que es
  // lo que useSyncExternalStore necesita para no re-renderizar en bucle.
  const raw = useSyncExternalStore(
    suscribir,
    () => (businessId ? leerCrudo(businessId) : null),
    () => null,
  );
  const items = useMemo(() => parsear(raw), [raw]);

  const mutar = useCallback((fn: (prev: CartItem[]) => CartItem[]) => {
    if (!businessId) return;
    escribir(businessId, fn(parsear(leerCrudo(businessId))));
  }, [businessId]);

  const add = useCallback((p: { id: string; name: string; price: number; image_url?: string | null }, qty = 1) => {
    mutar(prev => {
      const ya = prev.find(i => i.product_id === p.id);
      if (ya) return prev.map(i => i.product_id === p.id ? { ...i, qty: Math.min(MAX_QTY, i.qty + qty) } : i);
      return [...prev, { product_id: p.id, name: p.name, price: Number(p.price), qty: Math.min(MAX_QTY, qty), image_url: p.image_url ?? null }];
    });
  }, [mutar]);

  const setQty = useCallback((productId: string, qty: number) => {
    mutar(prev => qty <= 0
      ? prev.filter(i => i.product_id !== productId)
      : prev.map(i => i.product_id === productId ? { ...i, qty: Math.min(MAX_QTY, Math.floor(qty)) } : i));
  }, [mutar]);

  const remove = useCallback((productId: string) => {
    mutar(prev => prev.filter(i => i.product_id !== productId));
  }, [mutar]);

  const clear = useCallback(() => { if (businessId) escribir(businessId, []); }, [businessId]);

  /**
   * Alinea el carrito con la carta actual: saca lo que ya no está disponible
   * y actualiza nombre y precio. Sin esto el total del botón podía no
   * coincidir con lo que después cobra Mercado Pago.
   */
  const sync = useCallback((productos: { id: string; name: string; price: number; image_url?: string | null }[]) => {
    if (!businessId) return;
    const actual = parsear(leerCrudo(businessId));
    if (!actual.length) return;
    const porId = new Map(productos.map(p => [p.id, p]));
    const nuevo = actual
      .filter(i => porId.has(i.product_id))
      .map(i => {
        const p = porId.get(i.product_id)!;
        return { ...i, name: p.name, price: Number(p.price), image_url: p.image_url ?? i.image_url ?? null };
      });
    // Solo escribe si cambió algo: escribir avisa a los suscriptores y un
    // sync incondicional dentro de un efecto sería un bucle de renders.
    if (JSON.stringify(nuevo) !== JSON.stringify(actual)) escribir(businessId, nuevo);
  }, [businessId]);

  const qtyOf = useCallback((productId: string) => items.find(i => i.product_id === productId)?.qty ?? 0, [items]);

  const count = useMemo(() => items.reduce((n, i) => n + i.qty, 0), [items]);
  const total = useMemo(() => Math.round(items.reduce((n, i) => n + i.price * i.qty, 0) * 100) / 100, [items]);

  return { items, count, total, add, remove, setQty, clear, sync, qtyOf };
}

// ============================================================
// Checkout (Edge Function `checkout`)
// ============================================================

/**
 * Llama a la Edge Function de pagos y devuelve el cuerpo, o lanza un Error
 * con el mensaje que armó el servidor.
 *
 * supabase-js envuelve las respuestas no-2xx en FunctionsHttpError y su
 * `message` es genérico ("Edge Function returned a non-2xx status code").
 * El texto útil —"Uno de los productos ya no está disponible"— viene en el
 * cuerpo, que hay que leer aparte desde `error.context`.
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

// ============================================================
// Pedir sesión sin perder dónde estaba
// ============================================================

export const CLAVE_VOLVER = 'pinto:volver';

/**
 * Ruta a /login que recuerda adónde volver.
 *
 * Se deja la pista en los dos lados: en la URL (?volver=) y en
 * sessionStorage, porque el login puede pasar por el registro o por el mail
 * de confirmación y la query se pierde en el camino. Solo se aceptan rutas
 * internas: un `volver` que empiece con "//" o "http" sería una redirección
 * abierta.
 */
export function rutaLogin(volver: string): string {
  const seguro = volver.startsWith('/') && !volver.startsWith('//') ? volver : '/';
  try { window.sessionStorage.setItem(CLAVE_VOLVER, seguro); } catch { /* storage bloqueado */ }
  return `/login/?volver=${encodeURIComponent(seguro)}`;
}

/**
 * Adónde volver después de entrar o registrarse. Lee ?volver= y, si no
 * está (el registro no lo propaga), lo guardado en sessionStorage. Lo
 * consume: una sola vez. Solo rutas internas.
 */
export function consumirVolver(): string {
  let v: string | null = null;
  try {
    v = new URLSearchParams(window.location.search).get('volver');
    if (!v) v = window.sessionStorage.getItem(CLAVE_VOLVER);
    window.sessionStorage.removeItem(CLAVE_VOLVER);
  } catch { /* storage bloqueado */ }
  return v && v.startsWith('/') && !v.startsWith('//') ? v : '/';
}
