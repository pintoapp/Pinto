'use client';

import { supabase } from './supabase';

/**
 * Confirmación del mail del registro.
 *
 * Supabase manda el mail solo si "Confirm email" está activado en el
 * proyecto (Authentication → Sign In / Providers → Email). Con eso prendido,
 * signUp no abre sesión y el login devuelve "Email not confirmed" hasta que
 * se toca el link. El link vuelve a /confirmado/, que se ve en el navegador
 * aunque el resto de la app sea solo la portada de instalación.
 */

/** URL pública del sitio, sin barra final. */
export function siteUrl(): string {
  const url = process.env.NEXT_PUBLIC_SITE_URL
    || `${window.location.origin}${process.env.NEXT_PUBLIC_BASE_PATH || ''}`;
  return url.replace(/\/$/, '');
}

export const confirmRedirect = () => `${siteUrl()}/confirmado/`;

/** Reenvía el mail de confirmación. Tira el error ya traducido. */
export async function resendConfirmation(email: string): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: { emailRedirectTo: confirmRedirect() },
  });
  if (error) throw new Error(authErrorEs(error.message));
}

export const isEmailNotConfirmed = (msg: string) => /email not confirmed/i.test(msg);

/** Los mensajes de Supabase Auth vienen en inglés. */
export function authErrorEs(msg: string): string {
  if (isEmailNotConfirmed(msg)) return 'Todavía no confirmaste tu mail. Abrí el link que te mandamos (mirá también en spam).';
  if (/invalid login credentials/i.test(msg)) return 'El mail o la contraseña no son correctos.';
  if (/user already registered|already been registered/i.test(msg)) return 'Ya hay una cuenta con ese mail. Iniciá sesión o recuperá la contraseña.';
  // Dos límites distintos de Supabase: la espera por dirección ("after 42
  // seconds") y el tope de mails por hora de todo el proyecto ("email rate
  // limit exceeded"). El segundo no se arregla esperando un minuto.
  const espera = /after (\d+) seconds?/i.exec(msg);
  if (espera) return `Esperá ${espera[1]} segundos antes de pedir otro mail.`;
  if (/email rate limit/i.test(msg)) return 'Ahora no podemos mandar el mail de confirmación. Probá de nuevo en un rato.';
  if (/rate limit|security purposes/i.test(msg)) return 'Hiciste muchos intentos seguidos. Probá de nuevo en unos minutos.';
  if (/invalid.*email|unable to validate email|email address .* is invalid/i.test(msg)) return 'Ese mail no es válido. Revisá que esté bien escrito.';
  if (/password should be at least/i.test(msg)) return 'La contraseña debe tener al menos 6 caracteres.';
  if (/failed to fetch|network/i.test(msg)) return 'Sin conexión. Probá de nuevo en un momento.';
  return msg;
}
