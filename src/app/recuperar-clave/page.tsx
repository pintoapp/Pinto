'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { ArrowLeft, Mail } from 'lucide-react';

export default function RecoverPasswordPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) { setError('Ingresá tu email'); return; }
    
    setLoading(true);
    setError('');
    
    try {
      // La URL pública configurada manda; si falta, en la PWA el origin real
      // del sitio sirve igual (ya no existe el "https://localhost" del APK).
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
        || `${window.location.origin}${process.env.NEXT_PUBLIC_BASE_PATH || ''}`;

      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${siteUrl.replace(/\/$/, '')}/actualizar-clave/`,
      });

      if (error) throw error;
      
      setSuccess(true);
    } catch (err: any) {
      setError(err.message || 'Error al enviar el email');
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="min-h-screen flex flex-col justify-center px-6">
        <div className="max-w-sm mx-auto w-full text-center">
          <div className="w-16 h-16 bg-brand-50 rounded-full flex items-center justify-center mx-auto mb-6">
            <Mail className="text-brand-500" size={28} />
          </div>
          <h1 className="text-2xl font-bold text-ink mb-2">¡Email enviado!</h1>
          <p className="text-muted mb-8">
            Revisá tu bandeja de entrada. Te enviamos un link para que puedas cambiar tu contraseña.
          </p>
          <button
            onClick={() => router.push('/login')}
            className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl transition shadow-md shadow-brand-500/20"
          >
            Volver a iniciar sesión
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col justify-center px-6">
      <button
        onClick={() => router.push('/login')}
        aria-label="Volver a iniciar sesión"
        className="absolute left-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"
        style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
      >
        <ArrowLeft size={22} />
      </button>

      <div className="max-w-sm mx-auto w-full">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold text-ink">Recuperar clave</h1>
          <p className="text-muted mt-2">Te enviaremos un link para restablecerla</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="rec-email" className="block text-sm font-medium text-ink-soft mb-1">Email</label>
            <input
              id="rec-email"
              autoComplete="email"
              inputMode="email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm"
              placeholder="tu@email.com"
              required
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl hover:bg-brand-600 disabled:opacity-50 transition shadow-md shadow-brand-500/20"
          >
            {loading ? 'Enviando...' : 'Enviar instrucciones'}
          </button>
        </form>

        <p className="text-center text-sm text-muted mt-6">
          ¿Te acordaste?{' '}
          <Link href="/login" className="text-brand-500 font-medium inline-block py-3 -my-3">Iniciá sesión</Link>
        </p>
      </div>
    </div>
  );
}
