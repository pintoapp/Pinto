'use client';

import { useState } from 'react';
import { consumirVolver } from '@/lib/volver';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth';
import { isEmailNotConfirmed, resendConfirmation } from '@/lib/emailConfirm';
import { Eye, EyeOff, ArrowLeft } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sinConfirmar, setSinConfirmar] = useState(false);
  const [reenvio, setReenvio] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) { setError('Completá todos los campos'); return; }
    setLoading(true);
    setError('');
    setSinConfirmar(false);
    setReenvio('');
    try {
      await signIn(email, password);
      router.push(consumirVolver());
    } catch (err: any) {
      setError(err.message || 'Error al iniciar sesión');
      setSinConfirmar(isEmailNotConfirmed(String(err.cause ?? '')));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center px-6">
      {/* top con el recorte del notch: en la PWA instalada el botón quedaba
          debajo de la isla. Sin historial (se abrió /login directo) vuelve
          al inicio en vez de no hacer nada. */}
      <button
        onClick={() => (window.history.length > 1 ? router.back() : router.push('/'))}
        aria-label="Volver"
        className="absolute left-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"
        style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
      ><ArrowLeft size={22} /></button>

      <div className="max-w-sm mx-auto w-full">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-display font-bold text-gradient">Pintó</h1>
          <p className="text-muted mt-1">Iniciá sesión para continuar</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100">
              {error}
              {sinConfirmar && (
                <button type="button" disabled={reenvio === 'enviando' || reenvio === 'ok'}
                  onClick={async () => {
                    setReenvio('enviando');
                    try { await resendConfirmation(email); setReenvio('ok'); }
                    catch (e) { setReenvio((e as Error).message); }
                  }}
                  className="block mt-2 min-h-[36px] font-semibold underline disabled:no-underline">
                  {reenvio === 'enviando' ? 'Enviando…' : reenvio === 'ok' ? 'Listo, revisá tu correo ✓' : reenvio || 'Mandarme el mail de nuevo'}
                </button>
              )}
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="block text-sm font-medium text-ink-soft mb-1">Email</label>
            <input
              id="login-email"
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
            <label htmlFor="login-clave" className="block text-sm font-medium text-ink-soft mb-1">Contraseña</label>
            <div className="relative">
              <input
                id="login-clave"
                autoComplete="current-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm pr-12"
                placeholder="••••••••"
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
            <div className="flex justify-end mt-1">
              <Link href="/recuperar-clave" className="text-xs text-brand-500 font-medium py-3 -my-2">
                ¿Olvidaste tu contraseña?
              </Link>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl hover:bg-brand-600 disabled:opacity-50 transition shadow-md shadow-brand-500/20"
          >
            {loading ? 'Ingresando...' : 'Iniciar sesión'}
          </button>
        </form>

        <p className="text-center text-sm text-muted mt-6">
          ¿No tenés cuenta?{' '}
          <Link href="/registro" className="text-brand-500 font-medium inline-block py-3 -my-3">Registrate</Link>
        </p>
      </div>
    </div>
  );
}
