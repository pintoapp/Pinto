'use client';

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
