'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  UtensilsCrossed, ShoppingBag, CalendarClock, Ticket, type LucideIcon,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { sbList } from '@/lib/sb';

/**
 * Las palabras de cada rubro.
 *
 * La app hablaba como si todos los negocios fueran bares y restaurantes ("la
 * carta", "reservar mesa", "postre de regalo"). Desde 035_rubros.sql cada
 * categoría tiene un `kind` y la app elige el vocabulario con él:
 *
 *   gastronomia  Carta · Reservar mesa · Pedir para retirar
 *   tienda       Productos · Reservar para retirar (sin reservas de mesa)
 *   servicio     Servicios · Pedir turno (sin cantidad de personas)
 *   actividad    Actividades · Reservar lugar
 *
 * Además cada categoría puede traer palabras propias (catalog_label,
 * booking_label): un hotel muestra "Habitaciones" y "Reservar habitación",
 * una cancha "Canchas" y "Reservar cancha". Se resuelve primero la de la
 * categoría y después la del kind. Los alojamientos (hotel, motel, cabañas)
 * son "servicio" pero sí piden cuántas personas.
 *
 * Lo que está HABILITADO lo siguen diciendo businesses.accepts_bookings y
 * accepts_pickup: el rubro solo cambia las palabras y lo que se sugiere en
 * los ajustes (`ofrecer`). Un negocio sin categoría o con un kind que no se
 * conoce se trata como tienda, el vocabulario más neutro.
 *
 * Para que funcione, la consulta del negocio tiene que traer el kind:
 * `category:business_categories(name, icon, kind, slug, catalog_label, booking_label)`.
 */

export const RUBRO_KINDS = ['gastronomia', 'tienda', 'servicio', 'actividad'] as const;
export type RubroKind = (typeof RUBRO_KINDS)[number];

export const RUBRO_DEFAULT: RubroKind = 'tienda';

export type Rubro = {
  kind: RubroKind;
  /** Título del grupo en el selector de categorías: "Gastronomía", "Tiendas"… */
  grupo: string;

  // ── Catálogo ──
  /** Pestaña y título: "Carta", "Productos", "Servicios", "Actividades". */
  catalogo: string;
  /** "la carta", "los productos"… */
  elCatalogo: string;
  /** "su carta", "sus productos"… (del negocio, visto por el cliente) */
  suCatalogo: string;
  /** "tu carta", "tus productos"… (visto por el dueño) */
  tuCatalogo: string;
  /** Botón debajo de una publicación con producto: "Ver en la carta", "Ver producto"… */
  verItem: string;
  /** Un ítem del catálogo: "producto", "servicio", "actividad". */
  item: string;
  /** "actividad" es femenino: "Nueva actividad". */
  itemFem: boolean;
  /** Lo que cuenta el encabezado del perfil: "productos", "servicios"… */
  itemsPlural: string;
  Icono: LucideIcon;
  emoji: string;
  /** Categorías sugeridas al cargar un ítem. */
  sugerencias: string[];
  /** Placeholder del nombre del ítem. */
  ejemploItem: string;
  /** Qué subir en una publicación o historia. */
  ejemploPost: string;
  /** Una historia de lo que pasa hoy. */
  ejemploHistoria: string;

  /** Botón para escribirle al negocio en su página. */
  mensaje: string;

  // ── Reserva (business_requests kind = 'booking') ──
  reserva: {
    /** Si tiene sentido ofrecerla en los ajustes. Lo habilitado lo dice accepts_bookings. */
    ofrecer: boolean;
    /** Botón en la página del negocio: "Reservar mesa", "Pedir turno"… */
    accion: string;
    /** Título de la hoja: "Reservar mesa en X". */
    titulo: (negocio: string) => string;
    /** Botón de enviar. */
    enviar: string;
    /** Título de la hoja cuando salió bien. */
    listo: string;
    /** Sustantivo con detalle: "Reserva de mesa", "Turno", "Reserva de lugar". */
    nombre: string;
    /** "reserva" | "turno": para "Confirmada"/"Confirmado". */
    femenino: boolean;
    /** Si pide cuántas personas. Sin esto se manda 1. */
    conPersonas: boolean;
    personasPregunta: string;
    notaEjemplo: string;
    pie: string;
    /** Tarjeta de ajustes. */
    ajustesTitulo: string;
    ajustesTexto: string;
  };

  // ── Pedido para retirar (business_requests kind = 'pickup') ──
  pedido: {
    /** Si tiene sentido ofrecerlo en los ajustes. Lo habilitado lo dice accepts_pickup. */
    ofrecer: boolean;
    /** "Pedir para retirar" / "Reservar para retirar". */
    accion: string;
    /** Botón de enviar el pedido. */
    enviar: string;
    /** Bajada en la pestaña del catálogo cuando se puede pedir. */
    ayuda: string;
    notaEjemplo: string;
    ajustesTitulo: string;
    ajustesTexto: string;
  };

  /** Ejemplos del beneficio Plus. */
  perkEjemplos: string[];
};

const GASTRONOMIA: Rubro = {
  kind: 'gastronomia',
  grupo: 'Gastronomía',
  catalogo: 'Carta',
  elCatalogo: 'la carta',
  suCatalogo: 'su carta',
  tuCatalogo: 'tu carta',
  verItem: 'Ver en la carta',
  item: 'producto',
  itemFem: false,
  itemsPlural: 'productos',
  Icono: UtensilsCrossed,
  emoji: '🍽️',
  sugerencias: ['Cafetería', 'Desayunos', 'Bebidas', 'Comidas', 'Postres', 'Promos'],
  ejemploItem: 'Ej: Café con leche + 2 medialunas',
  ejemploPost: 'El plato del día, el local lleno, la promo.',
  ejemploHistoria: '¡Salieron las medialunas!',
  mensaje: 'Mensaje',
  reserva: {
    ofrecer: true,
    accion: 'Reservar mesa',
    titulo: n => `Reservar mesa en ${n}`,
    enviar: 'Pedir reserva',
    listo: 'Reserva pedida',
    nombre: 'Reserva de mesa',
    femenino: true,
    conPersonas: true,
    personasPregunta: '¿Cuántos van?',
    notaEjemplo: 'Es un cumpleaños, venimos con un cochecito…',
    pie: 'No se cobra nada. El local confirma si tiene lugar.',
    ajustesTitulo: 'Reservas de mesa',
    ajustesTexto: 'Te piden mesa para un día, una hora y cuántos van. Vos confirmás si tenés lugar.',
  },
  pedido: {
    ofrecer: true,
    accion: 'Pedir para retirar',
    enviar: 'Hacer pedido · pagás al retirar',
    ayuda: 'Pedí para retirar y pagás en el local.',
    notaEjemplo: 'Sin cebolla, con cubiertos…',
    ajustesTitulo: 'Pedidos para retirar',
    ajustesTexto: 'Arman el pedido con tu carta y lo pagan al retirar.',
  },
  perkEjemplos: ['Postre de regalo', '10% extra en tu cuenta', '2x1 en café los martes'],
};

const TIENDA: Rubro = {
  kind: 'tienda',
  grupo: 'Tiendas',
  catalogo: 'Productos',
  elCatalogo: 'los productos',
  suCatalogo: 'sus productos',
  tuCatalogo: 'tus productos',
  verItem: 'Ver producto',
  item: 'producto',
  itemFem: false,
  itemsPlural: 'productos',
  Icono: ShoppingBag,
  emoji: '🛍️',
  sugerencias: ['Novedades', 'Más vendidos', 'Ofertas', 'Accesorios', 'Regalos', 'Promos'],
  ejemploItem: 'Ej: Remera de algodón',
  ejemploPost: 'Lo nuevo que entró, la vidriera, la promo.',
  // Una tienda no toma reservas de mesa: lo natural es preguntar por chat.
  ejemploHistoria: '¡Llegó la temporada nueva!',
  mensaje: 'Consultar',
  reserva: {
    ofrecer: false,
    accion: 'Reservar',
    titulo: n => `Reservar en ${n}`,
    enviar: 'Pedir reserva',
    listo: 'Reserva pedida',
    nombre: 'Reserva',
    femenino: true,
    conPersonas: false,
    personasPregunta: '¿Cuántos van?',
    notaEjemplo: 'Qué querés ver o probarte…',
    pie: 'No se cobra nada. El local confirma el horario.',
    ajustesTitulo: 'Reservas de horario',
    ajustesTexto: 'Te piden un día y una hora para ir (probarse algo, una visita). Vos confirmás.',
  },
  pedido: {
    ofrecer: true,
    accion: 'Reservar para retirar',
    enviar: 'Reservar · pagás al retirar',
    ayuda: 'Reservá para retirar y pagás en el local.',
    notaEjemplo: 'Talle M, es para regalo…',
    ajustesTitulo: 'Reservas para retirar',
    ajustesTexto: 'Te apartan productos de tu catálogo y los pagan al retirar.',
  },
  perkEjemplos: ['10% extra', 'Envoltorio de regalo gratis', 'Envío gratis en el centro'],
};

const SERVICIO: Rubro = {
  kind: 'servicio',
  grupo: 'Servicios',
  catalogo: 'Servicios',
  elCatalogo: 'los servicios',
  suCatalogo: 'sus servicios',
  tuCatalogo: 'tus servicios',
  verItem: 'Ver servicio',
  item: 'servicio',
  itemFem: false,
  itemsPlural: 'servicios',
  Icono: CalendarClock,
  emoji: '🗓️',
  sugerencias: ['Servicios', 'Combos', 'Primera vez', 'Promos'],
  ejemploItem: 'Ej: Corte + lavado',
  ejemploPost: 'Un trabajo terminado, el equipo, la promo.',
  ejemploHistoria: '¡Me quedan dos turnos para hoy!',
  mensaje: 'Mensaje',
  reserva: {
    ofrecer: true,
    accion: 'Pedir turno',
    titulo: n => `Pedir turno en ${n}`,
    enviar: 'Pedir turno',
    listo: 'Turno pedido',
    nombre: 'Turno',
    femenino: false,
    conPersonas: false,
    personasPregunta: '¿Cuántas personas?',
    notaEjemplo: 'Qué te querés hacer, si es la primera vez…',
    pie: 'No se cobra nada. El negocio confirma si tiene el horario.',
    ajustesTitulo: 'Turnos',
    ajustesTexto: 'Te piden turno para un día y una hora. Vos confirmás si lo tenés libre.',
  },
  pedido: {
    ofrecer: false,
    accion: 'Pedir para retirar',
    enviar: 'Hacer pedido · pagás al retirar',
    ayuda: 'Pedí para retirar y pagás en el local.',
    notaEjemplo: 'Algo que el negocio tenga que saber…',
    ajustesTitulo: 'Pedidos para retirar',
    ajustesTexto: 'Arman el pedido con tu catálogo y lo pagan al retirar.',
  },
  perkEjemplos: ['15% en tu primer turno', 'Lavado de regalo con el corte', 'Control gratis'],
};

const ACTIVIDAD: Rubro = {
  kind: 'actividad',
  grupo: 'Actividades',
  catalogo: 'Actividades',
  elCatalogo: 'las actividades',
  suCatalogo: 'sus actividades',
  tuCatalogo: 'tus actividades',
  verItem: 'Ver actividad',
  item: 'actividad',
  itemFem: true,
  itemsPlural: 'actividades',
  Icono: Ticket,
  emoji: '🎟️',
  sugerencias: ['Clases', 'Entradas', 'Pases', 'Promos'],
  ejemploItem: 'Ej: Clase de prueba',
  ejemploPost: 'La clase de hoy, el lugar lleno, la promo.',
  ejemploHistoria: '¡Quedan lugares para la clase de las 19!',
  mensaje: 'Mensaje',
  reserva: {
    ofrecer: true,
    accion: 'Reservar lugar',
    titulo: n => `Reservar lugar en ${n}`,
    enviar: 'Pedir lugar',
    listo: 'Lugar pedido',
    nombre: 'Reserva de lugar',
    femenino: true,
    conPersonas: true,
    personasPregunta: '¿Cuántas personas?',
    notaEjemplo: 'Es la primera vez, venimos con chicos…',
    pie: 'No se cobra nada. El lugar confirma si hay cupo.',
    ajustesTitulo: 'Reservas de lugar',
    ajustesTexto: 'Te reservan lugar para un día, una hora y cuántas personas. Vos confirmás si hay cupo.',
  },
  pedido: {
    ofrecer: false,
    accion: 'Pedir para retirar',
    enviar: 'Hacer pedido · pagás al retirar',
    ayuda: 'Pedí para retirar y pagás en el lugar.',
    notaEjemplo: 'Algo que el lugar tenga que saber…',
    ajustesTitulo: 'Pedidos para retirar',
    ajustesTexto: 'Arman el pedido con tu catálogo y lo pagan al retirar.',
  },
  perkEjemplos: ['Entrada 2x1', 'Clase de prueba gratis', 'Bebida de regalo'],
};

export const RUBROS: Record<RubroKind, Rubro> = {
  gastronomia: GASTRONOMIA,
  tienda: TIENDA,
  servicio: SERVICIO,
  actividad: ACTIVIDAD,
};

/** La categoría embebida tal como la trae `category:business_categories(...)`. */
export type CategoriaRubro = {
  kind?: string | null;
  slug?: string | null;
  catalog_label?: string | null;
  booking_label?: string | null;
};

/** Algo que puede tener la categoría embebida (un negocio, una fila con `business`). */
type ConCategoria = { category?: CategoriaRubro | null } | null | undefined;
type Entrada = ConCategoria | CategoriaRubro | string | null | undefined;

/** Alojamientos: aunque sean "servicio", reservan para varias personas. */
const SLUGS_ALOJAMIENTO = ['hotel', 'motel', 'alojamiento'];

export function esRubroKind(k: unknown): k is RubroKind {
  return typeof k === 'string' && (RUBRO_KINDS as readonly string[]).includes(k);
}

function categoriaDe(x: Entrada): CategoriaRubro | null {
  if (!x) return null;
  if (typeof x === 'string') return { kind: x };
  // Un negocio (con o sin la categoría embebida): nunca leer sus propias
  // columnas como si fueran de la categoría (businesses también tiene slug).
  if ('category' in x || 'category_id' in x) return (x as { category?: CategoriaRubro | null }).category ?? null;
  return x as CategoriaRubro;
}

/** El kind de un negocio, de su categoría o un kind suelto. Desconocido → tienda. */
export function kindDe(x: Entrada): RubroKind {
  const k = categoriaDe(x)?.kind;
  return esRubroKind(k) ? k : RUBRO_DEFAULT;
}

const limpio = (t: string | null | undefined) => (t ?? '').trim();

/** "Habitaciones", "Excursiones", "Canchas" → femenino; "Planes y clases", "Salones" → masculino. */
function esFemenino(palabra: string): boolean {
  const w = palabra.toLowerCase();
  return /(ión|iones|a|as)$/.test(w);
}

function articulos(etiqueta: string) {
  const primera = etiqueta.split(/\s+/)[0] ?? etiqueta;
  const plural = /s$/i.test(primera);
  const fem = esFemenino(primera);
  const lower = etiqueta.charAt(0).toLowerCase() + etiqueta.slice(1);
  const el = plural ? (fem ? 'las' : 'los') : (fem ? 'la' : 'el');
  return {
    el: `${el} ${lower}`,
    su: `${plural ? 'sus' : 'su'} ${lower}`,
    tu: `${plural ? 'tus' : 'tu'} ${lower}`,
    plural,
    lower,
  };
}

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** "Reservar habitación" → "Reserva de habitación"; "Pedir turno" → "Turno"; "Coordinar retiro" → "Retiro". */
function nombreDeReserva(accion: string, porDefecto: Rubro['reserva']): { nombre: string; femenino: boolean } {
  const [verbo, ...resto] = accion.split(/\s+/);
  const objeto = resto.join(' ');
  if (!objeto) return verbo === 'Reservar' ? { nombre: 'Reserva', femenino: true } : porDefecto;
  if (objeto.toLowerCase() === 'turno') return { nombre: 'Turno', femenino: false };
  if (verbo === 'Reservar') return { nombre: `Reserva de ${objeto}`, femenino: true };
  if (verbo === 'Consultar') return { nombre: `Consulta de ${objeto}`, femenino: true };
  return { nombre: capital(objeto), femenino: esFemenino(objeto.split(/\s+/)[0]) };
}

/**
 * El vocabulario de un negocio (o de su categoría, o de un kind).
 *
 * Primero las palabras propias de la categoría (catalog_label,
 * booking_label), después las del kind.
 */
export function rubroDe(x: Entrada): Rubro {
  const cat = categoriaDe(x);
  const base = RUBROS[kindDe(x)];
  const catalogLabel = limpio(cat?.catalog_label);
  const bookingLabel = limpio(cat?.booking_label);
  const slug = limpio(cat?.slug);
  const alojamiento = SLUGS_ALOJAMIENTO.includes(slug) || /habitaci[oó]n/i.test(bookingLabel);
  if (!catalogLabel && !bookingLabel && !alojamiento) return base;

  let r: Rubro = base;
  if (catalogLabel) {
    const a = articulos(catalogLabel);
    r = {
      ...r,
      catalogo: catalogLabel,
      elCatalogo: a.el,
      suCatalogo: a.su,
      tuCatalogo: a.tu,
      verItem: `Ver ${a.lower}`,
      // El encabezado tiene poco lugar: solo una palabra en plural.
      itemsPlural: a.plural && !/\s/.test(a.lower) ? a.lower : r.itemsPlural,
    };
  }
  if (bookingLabel) {
    const { nombre, femenino } = nombreDeReserva(bookingLabel, base.reserva);
    r = {
      ...r,
      reserva: {
        ...r.reserva,
        ofrecer: true,
        accion: bookingLabel,
        titulo: n => `${bookingLabel} en ${n}`,
        enviar: bookingLabel,
        listo: /^Consultar\b/.test(bookingLabel) ? `${nombre} enviada` : `${nombre} ${femenino ? 'pedida' : 'pedido'}`,
        nombre,
        femenino,
        ajustesTitulo: bookingLabel,
        ajustesTexto: `Te piden ${nombre.toLowerCase()} para un día y una hora. Vos confirmás si tenés lugar.`,
      },
    };
  }
  if (alojamiento) {
    r = {
      ...r,
      reserva: {
        ...r.reserva,
        conPersonas: true,
        personasPregunta: '¿Cuántas personas?',
        notaEjemplo: 'Cuántas noches, a qué hora llegan…',
        ajustesTexto: `Te piden ${r.reserva.nombre.toLowerCase()} para un día, una hora y cuántas personas. Vos confirmás si tenés lugar.`,
      },
    };
  }
  return r;
}

/** Lo mismo como hook, para usarlo en un componente. */
export function useRubro(x: Entrada): Rubro {
  const cat = categoriaDe(x);
  const kind = kindDe(x);
  const catalogLabel = cat?.catalog_label ?? null;
  const bookingLabel = cat?.booking_label ?? null;
  const slug = cat?.slug ?? null;
  return useMemo(
    () => rubroDe({ kind, catalog_label: catalogLabel, booking_label: bookingLabel, slug }),
    [kind, catalogLabel, bookingLabel, slug],
  );
}

/** Lo que va en `category:business_categories(...)` para que esto funcione. */
export const CATEGORIA_SELECT = 'name, icon, kind, slug, catalog_label, booking_label';

// ============================================================
// El rubro de un negocio del que solo se sabe el id
// ============================================================
//
// Las publicaciones y las historias llegan de posts_feed() y stories_bar(),
// que no traen la categoría. En vez de una consulta por tarjeta, los ids que
// se piden en el mismo instante se juntan en UNA consulta (`in('id', …)`),
// y react-query guarda cada uno una hora.

type Pendiente = { resolve: (c: CategoriaRubro | null) => void; reject: (e: unknown) => void };
let lote = new Map<string, Pendiente[]>();
let programado = false;

async function vaciarLote() {
  const actual = lote;
  lote = new Map();
  programado = false;
  const ids = Array.from(actual.keys());
  try {
    const rows = await sbList(
      supabase
        .from('businesses')
        .select('id, category:business_categories(name, icon, kind, slug, catalog_label, booking_label)')
        .in('id', ids),
    ) as unknown as { id: string; category: CategoriaRubro | null }[];
    const porId = new Map(rows.map(r => [r.id, r.category ?? null]));
    actual.forEach((ps, id) => ps.forEach(p => p.resolve(porId.get(id) ?? null)));
  } catch (e) {
    actual.forEach(ps => ps.forEach(p => p.reject(e)));
  }
}

function categoriaDeNegocio(businessId: string): Promise<CategoriaRubro | null> {
  return new Promise((resolve, reject) => {
    const ps = lote.get(businessId) ?? [];
    ps.push({ resolve, reject });
    lote.set(businessId, ps);
    if (!programado) {
      programado = true;
      setTimeout(() => { void vaciarLote(); }, 0);
    }
  });
}

/**
 * El vocabulario de un negocio a partir de su id. `null` mientras carga
 * (quien lo use muestra algo neutro); si falla, el de tienda.
 */
export function useRubroDeNegocio(businessId: string | null | undefined): Rubro | null {
  const q = useQuery({
    queryKey: ['rubro_negocio', businessId],
    queryFn: () => categoriaDeNegocio(businessId!),
    enabled: !!businessId,
    staleTime: 60 * 60_000,
    gcTime: 2 * 60 * 60_000,
    retry: 1,
  });
  if (q.isError) return RUBROS[RUBRO_DEFAULT];
  if (q.data === undefined) return null;
  return rubroDe(q.data);
}
