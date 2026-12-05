/**
 * Portada de instalación.
 *
 * En el navegador de un celular, Pintó no se usa: se instala. El link
 * muestra solo la descripción y el botón de instalar, sin la app detrás, y
 * terminada la instalación no pasa nada más: la persona vuelve a donde tocó
 * el link (WhatsApp, Instagram) y abre Pintó desde el ícono.
 *
 * Excepciones, que sí se ven en el navegador: lo que llega por mail
 * (confirmar la cuenta, recuperar y cambiar la contraseña), las páginas legales y /instalar.
 *
 * Este módulo no es 'use client' a propósito: el layout (servidor) mete el
 * script en el HTML para que la app no llegue a pintarse antes de hidratar.
 */

export const RUTAS_SIN_PORTADA = '\\/(instalar|confirmado|actualizar-clave|recuperar-clave|privacidad|seguridad-infantil)';

/**
 * Corre antes de que React hidrate. Marca <html data-portada> (el CSS de
 * globals.css esconde #app) y deja window.__pintoPortada, que es lo que lee
 * esPortada(): si una página no hidrata limpio, React redibuja el <html> y
 * se lleva puesto el atributo, pero la variable sigue ahí.
 */
export const SCRIPT_PORTADA = `(function(){try{
var u=navigator.userAgent||'';
var movil=/Android|iPad|iPhone|iPod/i.test(u)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
var instalada=window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
if(movil&&!instalada&&!/${RUTAS_SIN_PORTADA}/.test(location.pathname)){window.__pintoPortada=true;document.documentElement.setAttribute('data-portada','');}
}catch(e){}})();`;

export function esPortada(): boolean {
  if (typeof window === 'undefined') return false;
  return (window as Window & { __pintoPortada?: boolean }).__pintoPortada === true;
}
