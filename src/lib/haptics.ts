'use client';

/**
 * Respuesta háptica, versión web.
 *
 * navigator.vibrate existe en Chrome/Samsung/Firefox de Android; en iPhone no
 * hay API de vibración para la web y esto no hace nada. Todo es "mejor si
 * está": nunca se propaga un error, que falle la vibración no puede romper la
 * acción que la disparó.
 *
 * Las firmas siguen siendo async para no tocar a los que ya hacen `void tap()`.
 */

function vibrar(patron: number | number[]): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(patron);
    }
  } catch { /* sin motor háptico o bloqueado por el navegador */ }
  return Promise.resolve();
}

/** Toque corto: navegar, seleccionar, abrir algo. */
export const tap = () => vibrar(8);

/** Algo con peso: enviar un mensaje, sumarse a un plan. */
export const golpe = () => vibrar(18);

/** Salió bien: se aceptó la solicitud, se canjeó el QR, se pagó. */
export const exito = () => vibrar([14, 60, 22]);

/** Salió mal: no se pudo enviar, faltan datos. */
export const error = () => vibrar([40, 50, 40]);

/** Aviso intermedio: llegaste a un límite, hay algo que confirmar. */
export const aviso = () => vibrar([24, 40]);
