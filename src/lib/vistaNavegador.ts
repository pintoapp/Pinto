'use client';

import { useCallback, useSyncExternalStore, type MouseEvent } from 'react';
import { usePathname } from 'next/navigation';
import { isMobile, isStandalone } from './pwa';
import { RUTAS_COMPARTIBLES, RUTAS_SIN_PORTADA } from './portada';

/**
 * Pintó en el navegador del celular, en las páginas que se comparten.
 *
 * Un negocio, una promo o un plan mandados por WhatsApp se abren en el
 * navegador. Antes mostraban la portada de instalación y nada más: quien
 * recibía el link no veía de qué se trataba. Ahora se ven (lib/portada.ts:
 * RUTAS_COMPARTIBLES), con una barra "Instalá la app" abajo en vez de la
 * navegación, y todo lo que necesita la app —reservar, seguir, escribir,
 * pedir, sumarse a un plan, me gusta— abre la instalación en lugar de
 * actuar. El resto de la app sigue siendo solo portada.
 *
 * La detección es la misma que la del script de portada: celular y no
 * instalada.
 */

const reCompartible = new RegExp(RUTAS_COMPARTIBLES);
const reSinPortada = new RegExp(RUTAS_SIN_PORTADA);

/** Celular, en el navegador (no la app instalada). */
export function enNavegadorMovil(): boolean {
  if (typeof window === 'undefined') return false;
  try { return isMobile() && !isStandalone(); } catch { return false; }
}

export const esRutaCompartible = (pathname: string | null | undefined) => !!pathname && reCompartible.test(pathname);
export const esRutaSinPortada = (pathname: string | null | undefined) => !!pathname && reSinPortada.test(pathname);

const sinCambios = () => () => {};

/** ¿Estamos en el navegador del celular? (false en el servidor y al hidratar). */
export function useEnNavegadorMovil(): boolean {
  return useSyncExternalStore(sinCambios, enNavegadorMovil, () => false);
}

/** Navegador del celular y en una página compartible: barra de instalar y acciones bloqueadas. */
export function useVistaNavegador(): boolean {
  const pathname = usePathname();
  return useEnNavegadorMovil() && esRutaCompartible(pathname);
}

// ------------------------------------------------------------
// Pedir la instalación
// ------------------------------------------------------------

const EVENTO = 'pinto:pedir-instalar';

export const textoInstalar = (accion: string) => `Para ${accion}, instalá Pintó (es gratis y tarda 10 segundos)`;

/** Abre la pantalla de instalación de FirstRun, con un motivo opcional arriba. */
export function pedirInstalar(motivo?: string): void {
  try { window.dispatchEvent(new CustomEvent(EVENTO, { detail: { motivo } })); } catch { /* sin window */ }
}

export function onPedirInstalar(fn: (motivo?: string) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<{ motivo?: string }>).detail?.motivo);
  window.addEventListener(EVENTO, h);
  return () => window.removeEventListener(EVENTO, h);
}

/**
 * Para las acciones que necesitan la app.
 *
 *   const { pedir } = useRequiereApp();
 *   const reservar = () => { if (pedir('reservar')) return; ... };
 *
 * `pedir` devuelve true si estamos en la vista del navegador (y ya abrió la
 * instalación): la acción no tiene que seguir.
 *
 * `interceptar` va en el onClickCapture de un contenedor y cubre lo que
 * dibujan componentes compartidos que la página no controla (la tarjeta de
 * una publicación): links a /mensajes y botones de "Me gusta".
 */
export function useRequiereApp() {
  const vista = useVistaNavegador();

  const pedir = useCallback((accion: string): boolean => {
    if (!vista) return false;
    pedirInstalar(textoInstalar(accion));
    return true;
  }, [vista]);

  const interceptar = useCallback((e: MouseEvent) => {
    if (!vista) return;
    const el = (e.target as Element | null)?.closest?.('a[href], button[aria-label]');
    if (!el) return;
    let accion: string | null = null;
    if (el.tagName === 'A') {
      if (/\/mensajes(\/|\?|$)/.test(el.getAttribute('href') || '')) accion = 'escribirle al negocio';
    } else if (/me gusta/i.test(el.getAttribute('aria-label') || '')) {
      accion = 'dar me gusta';
    }
    if (!accion) return;
    e.preventDefault();
    e.stopPropagation();
    pedirInstalar(textoInstalar(accion));
  }, [vista]);

  return { vista, pedir, interceptar };
}
