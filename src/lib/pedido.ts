'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';

/**
 * Pedido para retirar, uno por negocio, en localStorage. Sin pago: se paga
 * en el local al retirar.
 *
 * Por qué local y no en la base: es borrador puro. Nadie más lo lee, y
 * guardarlo en el servidor sería un insert por cada "+". Los precios que se
 * guardan acá son SOLO para mostrar: create_business_request() vuelve a leer
 * cada producto y arma el total con lo que dice la base, así que un pedido
 * viejo o manipulado no cambia lo que ve el negocio.
 *
 * Por qué uno por negocio: un pedido es de un solo local (lo retirás en un
 * mostrador).
 *
 * localStorage puede no existir o tirar (modo incógnito de Safari, storage
 * bloqueado): todo pasa por try/catch y en el peor caso el pedido vive
 * mientras la pestaña esté abierta.
 */

export type PedidoItem = {
  product_id: string;
  name: string;
  price: number;
  qty: number;
  image_url?: string | null;
};

type PedidoData = { items: PedidoItem[]; updated_at: number };

const PREFIJO = 'pinto:pedido:';
/** Lo mismo que acepta create_business_request() por línea. */
export const MAX_QTY = 50;
/** Productos distintos por pedido (también lo controla el servidor). */
export const MAX_LINEAS = 30;
// Un pedido olvidado tres días ya no refleja el catálogo: precios y stock
// cambian. Mejor arrancar de cero.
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

function parsear(raw: string | null): PedidoItem[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as PedidoData;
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

function escribir(businessId: string, items: PedidoItem[]) {
  const k = clave(businessId);
  const valor = JSON.stringify({ items, updated_at: Date.now() } satisfies PedidoData);
  try {
    if (items.length === 0) window.localStorage.removeItem(k);
    else window.localStorage.setItem(k, valor);
  } catch {
    if (items.length === 0) memoria.delete(k);
    else memoria.set(k, valor);
  }
  avisar();
}

function suscribir(fn: () => void) {
  oyentes.add(fn);
  // Otra pestaña (o la PWA y el navegador a la vez) tocó el pedido.
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIJO)) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    oyentes.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

type ProductoBase = { id: string; name: string; price: number; image_url?: string | null };

export function usePedido(businessId: string | null | undefined) {
  // El snapshot es el string crudo: dos lecturas iguales son `===`, que es
  // lo que useSyncExternalStore necesita para no re-renderizar en bucle.
  const raw = useSyncExternalStore(
    suscribir,
    () => (businessId ? leerCrudo(businessId) : null),
    () => null,
  );
  const items = useMemo(() => parsear(raw), [raw]);

  const mutar = useCallback((fn: (prev: PedidoItem[]) => PedidoItem[]) => {
    if (!businessId) return;
    escribir(businessId, fn(parsear(leerCrudo(businessId))));
  }, [businessId]);

  const add = useCallback((p: ProductoBase, qty = 1) => {
    mutar(prev => {
      const ya = prev.find(i => i.product_id === p.id);
      if (ya) return prev.map(i => i.product_id === p.id ? { ...i, qty: Math.min(MAX_QTY, i.qty + qty) } : i);
      if (prev.length >= MAX_LINEAS) return prev;
      return [...prev, { product_id: p.id, name: p.name, price: Number(p.price), qty: Math.min(MAX_QTY, qty), image_url: p.image_url ?? null }];
    });
  }, [mutar]);

  const setQty = useCallback((productId: string, qty: number) => {
    mutar(prev => qty <= 0
      ? prev.filter(i => i.product_id !== productId)
      : prev.map(i => i.product_id === productId ? { ...i, qty: Math.min(MAX_QTY, Math.floor(qty)) } : i));
  }, [mutar]);

  const clear = useCallback(() => { if (businessId) escribir(businessId, []); }, [businessId]);

  /**
   * Alinea el pedido con el catálogo actual: saca lo que ya no está disponible
   * y actualiza nombre y precio, para que el total de referencia no mienta.
   */
  const sync = useCallback((productos: ProductoBase[]) => {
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

  return { items, count, total, add, setQty, clear, sync, qtyOf };
}

// ============================================================
// Días y horarios para reservar o retirar
// ============================================================

export type HorarioNegocio = { weekday: number; opens_at: string | null; closes_at: string | null; is_closed: boolean };

const DIA_CORTO = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const PASO_MIN = 30;
const DESDE_DEF = 8 * 60;          // 08:00
const HASTA_DEF = 23 * 60 + 30;    // 23:30
/** Margen mínimo para hoy: no se ofrece una hora que ya pasó o está encima. */
const MARGEN_HOY_MIN = 15;

export type Dia = { fecha: Date; etiqueta: string; clave: string };

/** Hoy, Mañana y los días siguientes ("Sáb 12"). */
export function proximosDias(cuantos: number): Dia[] {
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  return Array.from({ length: cuantos }, (_, i) => {
    const f = new Date(hoy);
    f.setDate(hoy.getDate() + i);
    const etiqueta = i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : `${DIA_CORTO[f.getDay()]} ${f.getDate()}`;
    return { fecha: f, etiqueta, clave: `${f.getFullYear()}-${f.getMonth() + 1}-${f.getDate()}` };
  });
}

const aMinutos = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
const aHHMM = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/**
 * Horarios cada 30 min para un día. Si el negocio cargó horarios se usan
 * (hasta media hora antes del cierre; si cierra pasada la medianoche, hasta
 * las 23:30); si no, de 08:00 a 23:30. Un día marcado cerrado no ofrece
 * nada. Hoy no ofrece horas que ya pasaron.
 *
 * Es la hora del teléfono: los usuarios y los negocios están en la misma
 * ciudad.
 */
export function horariosDelDia(fecha: Date, horarios?: HorarioNegocio[] | null): string[] {
  let desde = DESDE_DEF;
  let hasta = HASTA_DEF;
  const h = horarios?.find(x => x.weekday === fecha.getDay());
  if (h) {
    if (h.is_closed) return [];
    if (h.opens_at && h.closes_at) {
      const abre = aMinutos(h.opens_at);
      const cierra = aMinutos(h.closes_at);
      desde = Math.ceil(abre / PASO_MIN) * PASO_MIN;
      hasta = cierra > abre ? Math.min(HASTA_DEF, cierra - PASO_MIN) : HASTA_DEF;
    }
  }

  const ahora = new Date();
  const esHoy = fecha.toDateString() === ahora.toDateString();
  const minimo = esHoy ? ahora.getHours() * 60 + ahora.getMinutes() + MARGEN_HOY_MIN : -1;

  const out: string[] = [];
  for (let m = desde; m <= hasta; m += PASO_MIN) {
    if (m >= minimo) out.push(aHHMM(m));
  }
  return out;
}

/** Día + "HH:MM" → ISO para la base. */
export function aISO(fecha: Date, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(fecha);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

/** "Hoy 21:30", "Mañana 13:00", "sáb 12/12 21:30". */
export function formatoCuando(iso: string | null | undefined): string {
  if (!iso) return 'Cuanto antes';
  const d = new Date(iso);
  const hora = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const dia = new Date(d);
  dia.setHours(0, 0, 0, 0);
  const diff = Math.round((dia.getTime() - hoy.getTime()) / 86_400_000);
  if (diff === 0) return `Hoy ${hora}`;
  if (diff === 1) return `Mañana ${hora}`;
  if (diff === -1) return `Ayer ${hora}`;
  const fecha = d.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'numeric' });
  return `${fecha} ${hora}`;
}

export type PedidoState = ReturnType<typeof usePedido>;
