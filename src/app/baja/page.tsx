'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight, LogIn, Mail, Smartphone, UserX } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { rutaLogin } from '@/lib/volver';
import { useEnNavegadorMovil } from '@/lib/vistaNavegador';
import { PageSpinner } from '@/components/shared/PageSpinner';

/**
 * Botón de baja (Res. 316/2022): dar de baja tiene que ser tan fácil como
 * contratar. La baja de verdad la hace la pantalla de cada suscripción (es
 * la que cancela en Mercado Pago); esta página lleva directo ahí según quién
 * sos, y si no podés entrar, ofrece el mail de soporte.
 */

const SOPORTE = 'soporte@pinto.app';
const MAILTO = `mailto:${SOPORTE}?subject=${encodeURIComponent('Baja de suscripción')}&body=${encodeURIComponent('Hola, quiero dar de baja mi suscripción a Pintó.\n\nNombre:\nMail de la cuenta:\nQué quiero dar de baja (plan de negocio / Pintó Plus):\n')}`;

export default function BajaPage() {
  const { user, role, profile, loading } = useAuth();
  const router = useRouter();
  const enNavegador = useEnNavegadorMovil();

  if (loading) return <PageSpinner />;

  const esPlus = !!profile?.is_verified;

  return (
    <div className="min-h-screen bg-canvas py-8 px-4 pb-24">
      <div className="max-w-lg mx-auto bg-surface rounded-2xl p-6 shadow-sm">
        <div className="w-12 h-12 rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-500 flex items-center justify-center mb-3">
          <UserX size={24} aria-hidden />
        </div>
        <h1 className="text-xl font-display font-bold text-ink">Botón de baja</h1>
        <p className="mt-2 text-sm text-muted">
          Podés dar de baja tu plan de negocio o tu Pintó Plus cuando quieras, sin costo y sin permanencia. Se deja
          de cobrar y lo que ya pagaste sigue funcionando hasta el final del período.
        </p>

        <div className="mt-5 space-y-3">
          {enNavegador ? (
            // En el navegador del celular la app no se abre (portada.ts): se
            // explica dónde está la baja dentro de la app instalada.
            <div className="rounded-2xl border border-line p-4 text-sm text-ink-soft space-y-2">
              <p className="flex items-start gap-2 font-semibold text-ink">
                <Smartphone size={18} className="text-brand-500 shrink-0 mt-0.5" aria-hidden /> Desde la app
              </p>
              <p>Abrí Pintó desde el ícono de tu celular y:</p>
              <ul className="list-disc pl-5 space-y-1">
                <li>Negocio: <b>Panel</b> → <b>Mi plan</b> → <b>Cancelar suscripción</b>.</li>
                <li>Pintó Plus: <b>Perfil</b> → <b>Pintó Plus</b> → <b>Cancelar suscripción</b>, al final.</li>
              </ul>
            </div>
          ) : user && role === 'business' ? (
            <Opcion href="/negocio/plan" titulo="Dar de baja el plan de mi negocio"
              texto={'Entrás a Mi plan y tocás "Cancelar suscripción" en tu plan actual.'} />
          ) : user ? (
            <Opcion href="/plus" titulo="Dar de baja Pintó Plus"
              texto={esPlus
                ? 'Entrás a Pintó Plus, bajás hasta el final y tocás "Cancelar suscripción".'
                : 'No vemos un Pintó Plus activo en tu cuenta. Igual podés revisarlo ahí.'} />
          ) : (
            <button
              onClick={() => router.push(rutaLogin('/baja'))}
              className="w-full min-h-[52px] rounded-xl bg-brand-500 text-white font-bold flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              <LogIn size={18} aria-hidden /> Iniciá sesión para dar de baja
            </button>
          )}
        </div>

        <div className="mt-5 rounded-2xl bg-subtle p-4 text-sm text-ink-soft">
          <p className="font-semibold text-ink">¿No podés entrar a tu cuenta?</p>
          <p className="mt-1">
            Escribinos a <b className="break-all">{SOPORTE}</b> con tu nombre y el mail de la cuenta, y la damos de baja
            por vos.
          </p>
          <a href={MAILTO} className="mt-3 min-h-[44px] inline-flex items-center gap-2 font-semibold text-brand-600">
            <Mail size={16} aria-hidden /> Escribir a soporte
          </a>
        </div>

        <div className="mt-6 pt-4 border-t border-line text-xs text-faint space-y-1.5">
          <p>
            ¿Contrataste hace menos de 10 días y querés que se anule? Usá el{' '}
            <Link href="/arrepentimiento" className="underline">Botón de arrepentimiento</Link>.
          </p>
          <p><Link href="/terminos" className="underline">Términos y condiciones</Link></p>
        </div>
      </div>
    </div>
  );
}

function Opcion({ href, titulo, texto }: { href: string; titulo: string; texto: string }) {
  return (
    <Link href={href} className="flex items-center gap-3 rounded-2xl border border-line-strong p-4 active:scale-[0.99] transition">
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-sm text-ink">{titulo}</p>
        <p className="text-xs text-muted mt-0.5">{texto}</p>
      </div>
      <ChevronRight size={18} className="text-faint shrink-0" aria-hidden />
    </Link>
  );
}
