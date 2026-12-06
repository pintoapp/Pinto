'use client';

import { useState } from 'react';
import { consumirVolver } from '@/lib/volver';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { Eye, EyeOff, ArrowLeft, User, Store, MailCheck } from 'lucide-react';
import type { UserRole } from '@/types/database';
import { resendConfirmation } from '@/lib/emailConfirm';

export default function RegisterPage() {
  const router = useRouter();
  const { signUp } = useAuth();
  const [role, setRole] = useState<UserRole>('user');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] = useState(false);
  const [reenvio, setReenvio] = useState<'' | 'enviando' | 'ok' | string>('');

  const reenviar = async () => {
    setReenvio('enviando');
    try { await resendConfirmation(email); setReenvio('ok'); }
    catch (err) { setReenvio((err as Error).message); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName || !email || !password) { setError('Completá todos los campos'); return; }
    if (password.length < 6) { setError('La contraseña debe tener al menos 6 caracteres'); return; }
    // La página de seguridad infantil declara un mínimo de 13 años y Play
    // pide coherencia entre esa declaración y la app. Antes no se preguntaba
    // la edad en ningún momento del alta.
    if (!acceptedTerms) {
      setError('Necesitamos que confirmes tu edad y aceptes los Términos y la Política de privacidad');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await signUp(email, password, fullName, role);
      // Con la confirmación de email activada, signUp no abre sesión: antes
      // se navegaba igual al inicio y el usuario quedaba como invitado sin
      // saber que tenía que abrir un mail.
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        setPendingConfirmation(true);
        return;
      }
      router.push(role === 'business' ? '/negocio/nuevo' : consumirVolver());
    } catch (err: any) {
      setError(err.message || 'Error al registrarse');
    } finally {
      setLoading(false);
    }
  };

  const volver = () => (window.history.length > 1 ? router.back() : router.push('/'));

  if (pendingConfirmation) {
    return (
      <div className="min-h-screen flex flex-col justify-center px-6 py-8">
        <div className="max-w-sm mx-auto w-full text-center" role="status">
          <div className="w-16 h-16 bg-brand-50 rounded-full flex items-center justify-center mx-auto mb-6">
            <MailCheck className="text-brand-500" size={28} />
          </div>
          <h1 className="text-2xl font-display font-bold text-ink mb-2">Te mandamos un mail para confirmar tu cuenta</h1>
          <p className="text-muted mb-1">Lo enviamos a <span className="font-medium text-ink-soft break-all">{email}</span>.</p>
          <p className="text-sm text-faint mb-6">
            Abrí el link del mail y después iniciá sesión. Si no lo ves, revisá la carpeta de spam.
          </p>
          <Link
            href="/login"
            className="block w-full min-h-[44px] py-3 bg-brand-500 text-white font-semibold rounded-xl"
          >
            Ir a iniciar sesión
          </Link>
          <button
            type="button"
            onClick={reenviar}
            disabled={reenvio === 'enviando' || reenvio === 'ok'}
            className="mt-3 w-full min-h-[44px] rounded-xl border border-line-strong text-sm font-semibold text-ink-soft disabled:opacity-60"
          >
            {reenvio === 'enviando' ? 'Enviando…' : reenvio === 'ok' ? 'Te lo mandamos de nuevo ✓' : 'No me llegó, mandarlo de nuevo'}
          </button>
          {reenvio && reenvio !== 'enviando' && reenvio !== 'ok' && (
            <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-300">{reenvio}</p>
          )}
          <button
            type="button"
            onClick={() => { setReenvio(''); setPendingConfirmation(false); }}
            className="mt-3 min-h-[44px] text-sm text-muted font-medium"
          >
            Me equivoqué de mail
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col justify-center px-6 py-8">
      {/* top con el recorte del notch: en la PWA instalada quedaba debajo de la isla. */}
      <button
        onClick={volver}
        aria-label="Volver"
        className="absolute left-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"
        style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
      ><ArrowLeft size={22} /></button>

      <div className="max-w-sm mx-auto w-full">
        <div className="text-center mb-6">
          <h1 className="text-3xl font-display font-bold text-gradient">Pintó</h1>
          <p className="text-muted mt-1">Creá tu cuenta</p>
        </div>

        {/* Role Selector */}
        <div className="grid grid-cols-2 gap-3 mb-6">
          <button
            type="button"
            aria-pressed={role === 'user'}
            onClick={() => setRole('user')}
            className={`flex flex-col items-center gap-1.5 p-4 rounded-2xl border-2 transition-all ${
              role === 'user' ? 'border-brand-500 bg-brand-50 shadow-md shadow-brand-500/10' : 'border-line-strong bg-surface'
            }`}
          >
            <User size={24} className={role === 'user' ? 'text-brand-500' : 'text-faint'} />
            <span className={`text-sm font-medium ${role === 'user' ? 'text-brand-600' : 'text-muted'}`}>Soy usuario</span>
            <span className="text-[0.65rem] text-faint">Descubrí planes</span>
          </button>
          <button
            type="button"
            aria-pressed={role === 'business'}
            onClick={() => setRole('business')}
            className={`flex flex-col items-center gap-1.5 p-4 rounded-2xl border-2 transition-all ${
              role === 'business' ? 'border-accent-500 bg-accent-50 shadow-md shadow-accent-500/10' : 'border-line-strong bg-surface'
            }`}
          >
            <Store size={24} className={role === 'business' ? 'text-accent-500' : 'text-faint'} />
            <span className={`text-sm font-medium ${role === 'business' ? 'text-accent-600' : 'text-muted'}`}>Soy negocio</span>
            <span className="text-[0.65rem] text-faint">Activá clientes</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100">{error}</div>
          )}

          <div>
            <label htmlFor="reg-nombre" className="block text-sm font-medium text-ink-soft mb-1">Nombre completo</label>
            <input
              id="reg-nombre"
              autoComplete="name"
              type="text"
              value={fullName}
              onChange={e => setFullName(e.target.value)}
              className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm"
              placeholder="Tu nombre"
            />
          </div>

          <div>
            <label htmlFor="reg-email" className="block text-sm font-medium text-ink-soft mb-1">Email</label>
            <input
              id="reg-email"
              inputMode="email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm"
              placeholder="tu@email.com"
              autoComplete="email"
            />
          </div>

          <div>
            <label htmlFor="reg-clave" className="block text-sm font-medium text-ink-soft mb-1">Contraseña</label>
            <div className="relative">
              <input
                id="reg-clave"
                autoComplete="new-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm pr-12"
                placeholder="Mínimo 6 caracteres"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                aria-pressed={showPassword}
                className="absolute right-0 top-0 h-full min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs text-muted leading-relaxed cursor-pointer">
            <input
              type="checkbox"
              checked={acceptedTerms}
              onChange={e => { setAcceptedTerms(e.target.checked); setError(''); }}
              className="mt-0.5 rounded border-line-strong shrink-0"
            />
            <span>
              Tengo 13 años o más y acepto los{' '}
              <Link href="/terminos" className="text-brand-500 underline">Términos y condiciones</Link>
              , la{' '}
              <Link href="/privacidad" className="text-brand-500 underline">Política de privacidad</Link>
              {' '}y los{' '}
              <Link href="/seguridad-infantil" className="text-brand-500 underline">estándares de seguridad</Link>
              {' '}de Pintó.
            </span>
          </label>

          <button
            type="submit"
            disabled={loading || !acceptedTerms}
            className={`w-full py-3 text-white font-semibold rounded-xl disabled:opacity-50 transition shadow-md ${
              role === 'business'
                ? 'bg-accent-500 hover:bg-accent-600 shadow-accent-500/20'
                : 'bg-brand-500 hover:bg-brand-600 shadow-brand-500/20'
            }`}
          >
            {loading ? 'Creando cuenta...' : role === 'business' ? 'Registrar mi negocio' : 'Crear cuenta'}
          </button>
        </form>

        <p className="text-center text-sm text-muted mt-6">
          ¿Ya tenés cuenta?{' '}
          <Link href="/login" className="text-brand-500 font-medium inline-block py-3 -my-3">Iniciá sesión</Link>
        </p>
      </div>
    </div>
  );
}
