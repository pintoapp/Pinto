'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, MailWarning } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { isMobile, isStandalone, BASE } from '@/lib/pwa';
import { resendConfirmation } from '@/lib/emailConfirm';
import { PageSpinner } from '@/components/shared/PageSpinner';

/**
 * Adonde vuelve el link del mail de confirmación. Casi siempre se abre en el
 * navegador del celular (desde Gmail), no en la app instalada: por eso es
 * una pantalla final, como la de "¡Listo!" de la instalación, que manda a
 * abrir Pintó desde el ícono.
 *
 * Flujo implícito: supabase-js toma el token del #hash y abre sesión solo.
 * Si el link venció, el hash trae error_code=otp_expired y se ofrece
 * reenviarlo.
 */
type Estado = 'cargando' | 'ok' | 'vencido' | 'sin-datos';

export default function ConfirmadoPage() {
  const [estado, setEstado] = useState<Estado>('cargando');
  const [enNavegadorDelCelu, setEnNavegadorDelCelu] = useState(false);

  useEffect(() => {
    setEnNavegadorDelCelu(isMobile() && !isStandalone());
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const errorCode = hash.get('error_code') || new URLSearchParams(window.location.search).get('error_code');
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user.email_confirmed_at) setEstado('ok');
      else if (errorCode || hash.get('error')) setEstado('vencido');
      else setEstado('sin-datos');
    });
  }, []);

  if (estado === 'cargando') return <PageSpinner />;

  return (
    <div className="min-h-[100dvh] max-w-md mx-auto flex flex-col items-center justify-center text-center px-8 py-10">
      {estado === 'ok' ? (
        <>
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`${BASE}/icons/icon-192.png`} alt="" width={104} height={104}
              className="rounded-[26px] shadow-2xl animate-bounce-in" />
            <span className="absolute -right-3 -bottom-3 w-11 h-11 rounded-full bg-green-500 text-white flex items-center justify-center shadow-lg ring-4 ring-canvas animate-bounce-in"
              style={{ animationDelay: '.35s' }}>
              <Check size={24} strokeWidth={3} aria-hidden />
            </span>
          </div>
          <h1 className="mt-8 text-2xl font-display font-extrabold text-ink animate-slide-up">¡Tu mail quedó confirmado!</h1>
          {enNavegadorDelCelu ? (
            <>
              <p className="mt-3 text-sm text-muted animate-slide-up" style={{ animationDelay: '.1s' }}>
                Abrí Pintó desde el ícono de tu pantalla de inicio. Si te lo pide, iniciá sesión con tu mail y contraseña.
              </p>
              <p className="mt-8 text-sm font-medium text-ink-soft">Ya podés cerrar esta página.</p>
            </>
          ) : (
            <Link href="/" className="mt-8 w-full min-h-[56px] rounded-2xl bg-gradient-to-r from-brand-500 to-accent-500 text-white text-base font-bold shadow-lg flex items-center justify-center">
              Entrar a Pintó
            </Link>
          )}
        </>
      ) : (
        <Reenviar vencido={estado === 'vencido'} />
      )}
    </div>
  );
}

function Reenviar({ vencido }: { vencido: boolean }) {
  const [email, setEmail] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [error, setError] = useState('');

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes('@')) { setError('Ingresá tu mail'); return; }
    setEnviando(true);
    setError('');
    try {
      await resendConfirmation(email);
      setEnviado(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="w-full">
      <div className="w-16 h-16 bg-brand-50 dark:bg-brand-500/15 rounded-full flex items-center justify-center mx-auto mb-6">
        <MailWarning className="text-brand-500" size={28} aria-hidden />
      </div>
      <h1 className="text-2xl font-display font-bold text-ink mb-2">
        {vencido ? 'Este link ya no sirve' : 'Confirmá tu mail'}
      </h1>
      <p className="text-sm text-muted mb-6">
        {vencido
          ? 'Venció o ya se usó. Si ya confirmaste, iniciá sesión en la app. Si no, te mandamos uno nuevo.'
          : 'Si ya tocaste el link del mail, iniciá sesión en la app. Si no te llegó, te lo mandamos de nuevo.'}
      </p>
      {enviado ? (
        <p role="status" className="rounded-2xl bg-green-50 dark:bg-green-500/10 text-green-700 dark:text-green-300 text-sm p-4">
          Listo, revisá tu correo (y la carpeta de spam).
        </p>
      ) : (
        <form onSubmit={enviar} className="space-y-3 text-left">
          {error && <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl">{error}</div>}
          <input type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
            placeholder="tu@email.com" aria-label="Tu mail"
            className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface outline-none focus:border-brand-400 text-sm" />
          <button type="submit" disabled={enviando}
            className="w-full min-h-[48px] rounded-xl bg-brand-500 text-white font-semibold disabled:opacity-60">
            {enviando ? 'Enviando…' : 'Mandarme otro mail'}
          </button>
        </form>
      )}
    </div>
  );
}
