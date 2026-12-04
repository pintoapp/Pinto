import { toAppUrl } from '@/lib/navigation';

/**
 * Prefijo de ruta de la web (GitHub Pages sirve el proyecto bajo /<repo>/).
 *
 * <Link> y router.push() lo agregan solos. Todo lo que navega por fuera del
 * router —un <a href> armado a mano, como el del popup de Leaflet, o
 * window.location— tiene que agregarlo a mano: sin él la PWA instalada pide
 * /campana/ en la raíz del dominio y GitHub Pages devuelve un 404.
 */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

/** Ruta de la app lista para un href o window.location (prefijo + barra final). */
export function hrefDeApp(route: string): string {
  return `${BASE_PATH}${toAppUrl(route)}`;
}
