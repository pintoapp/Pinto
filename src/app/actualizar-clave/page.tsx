'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { Eye, EyeOff, CheckCircle2 } from 'lucide-react';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { isMobile, isStandalone } from '@/lib/pwa';

export default function UpdatePasswordPage() {
  const router = useRouter();
  // El link del mail casi siempre se abre en el navegador del celular, no en
  // la app instalada, y desde una página web no se puede abrir la app. Ahí
  // "Volver a Pintó" llevaba a la portada de instalación: se le dice que
  // abra Pintó desde el ícono.
  const [enNavegadorDelCelu, setEnNavegadorDelCelu] = useState(false);
  useEffect(() => { setEnNavegadorDelCelu(isMobile() && !isStandalone()); }, []);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const attempted = useRef(false);

  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;

    const establish = async () => {
     try {
      // 0) Detectar error de Supabase en el hash (ej: otp_expired)
      const hash = window.location.hash;
      if (hash && hash.includes('error=')) {
        const hashParams = new URLSearchParams(hash.substring(1));
        const errorCode = hashParams.get('error_code');
        if (errorCode === 'otp_expired') {
          setError('El link expiró. Solicitá uno nuevo.');
        } else {
          setError(decodeURIComponent(hashParams.get('error_description') || 'Error desconocido'));
        }
        setReady(true);
        return;
      }

      // 1) Leer code de la URL (PKCE flow)
      const urlParams = new URLSearchParams(window.location.search);
      const code = urlParams.get('code');

      if (code) {
        try {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (!error) {
            setReady(true);
            return;
          }
        } catch (e) {
          // code inválido o expirado
        }
      }

      // 2) Leer hash fragment con access_token (implicit flow)
      if (hash && hash.includes('access_token')) {
        await new Promise(r => setTimeout(r, 1500));
        const { data } = await supabase.auth.getSession();
        if (data.session) {
          setReady(true);
          return;
        }
      }

      // 3) Verificar si ya hay sesión activa
      const { data } = await supabase.auth.getSession();
      if (data.session) {
        setReady(true);
        return;
      }

      // No hay sesión de ningún tipo
      setError('El link de recuperación expiró o es inválido.');
      setReady(true);
     } catch (e: any) {
      // Sin este catch, un getSession() que tiraba (red caída, lock de auth)
      // dejaba la pantalla en "Verificando link..." para siempre.
      setError(e?.message ? `No pudimos verificar el link: ${e.message}` : 'No pudimos verificar el link. Probá de nuevo.');
      setReady(true);
     }
    };

    void establish();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    
    if (password.length < 6) { setError('La clave debe tener al menos 6 caracteres'); return; }
    if (password !== confirmPassword) { setError('Las contraseñas no coinciden'); return; }
    
    setLoading(true);
    
    try {
      // Antes había un Promise.race contra un setTimeout de 5 s que resolvía
      // { error: null }: si la llamada tardaba más, la pantalla decía
      // "¡Clave actualizada!" aunque la contraseña NO se hubiera cambiado.
      // El usuario quedaba afuera de su cuenta creyendo que todo salió bien.
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;

      setSuccess(true);
    } catch (err: any) {
      setError(err?.message || 'No se pudo actualizar la contraseña. Probá de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  // La pantalla tapa todo (incluido el BottomNav) a propósito: el link del
  // mail abre directo acá. Pero en la PWA instalada no hay pestaña que
  // cerrar ni barra del navegador: sin un botón propio, el usuario quedaba
  // encerrado. Siempre hay un "Volver a Pintó".
  const overlay = 'flex flex-col justify-center px-6 bg-surface fixed inset-0 z-[100] overflow-y-auto';
  const overlayStyle = { paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' };
  const volver = enNavegadorDelCelu ? null : (
    <button
      type="button"
      onClick={() => router.replace('/')}
      className="w-full min-h-[44px] mt-3 py-3 text-sm font-medium text-muted border border-line-strong rounded-xl"
    >
      Volver a Pintó
    </button>
  );

  if (!ready) {
    return (
      <div className={overlay} style={overlayStyle}>
        <PageSpinner text="Verificando link de seguridad..." />
      </div>
    );
  }

  if (success) {
    return (
      <div className={overlay} style={overlayStyle}>
        <div className="max-w-sm mx-auto w-full text-center" role="status">
          <div className="w-16 h-16 bg-green-50 rounded-full flex items-center justify-center mx-auto mb-6">
            <CheckCircle2 className="text-green-500" size={28} />
          </div>
          <h1 className="text-2xl font-bold text-ink mb-2">¡Clave actualizada!</h1>
          {enNavegadorDelCelu ? (
            <>
              <p className="text-muted">
                Abrí Pintó desde el ícono de tu pantalla de inicio. Si te lo pide, entrá con tu mail y la contraseña nueva.
              </p>
              <p className="mt-8 text-sm font-medium text-ink-soft">Ya podés cerrar esta página.</p>
            </>
          ) : (
            <>
              <p className="text-muted mb-6">Tu contraseña fue cambiada con éxito.</p>
              <button
                type="button"
                onClick={() => router.replace('/')}
                className="w-full min-h-[44px] py-3 bg-brand-500 text-white font-semibold rounded-xl"
              >
                Volver a Pintó
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={overlay} style={overlayStyle}>
      <div className="max-w-sm mx-auto w-full">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold text-ink">Nueva contraseña</h1>
          <p className="text-muted mt-2">Elegí una clave que no hayas usado antes</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100">
              {error}
              {(error.includes('expiró') || error.includes('sesión') || error.includes('session')) && (
                <div className="mt-2">
                  <button type="button" onClick={() => router.push('/recuperar-clave')} className="min-h-[44px] font-semibold underline">
                    Solicitar nuevo link
                  </button>
                </div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="ac-clave" className="block text-sm font-medium text-ink-soft mb-1">Nueva contraseña</label>
            <div className="relative">
              <input
                id="ac-clave"
                autoComplete="new-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => { setPassword(e.target.value); setError(''); }}
                className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm pr-12"
                placeholder="••••••••"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                aria-pressed={showPassword}
                className="absolute right-0 top-0 min-w-[44px] min-h-[44px] h-full flex items-center justify-center text-faint"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="ac-confirmar" className="block text-sm font-medium text-ink-soft mb-1">Confirmar contraseña</label>
            <input
              id="ac-confirmar"
              autoComplete="new-password"
              type={showPassword ? 'text' : 'password'}
              value={confirmPassword}
              onChange={e => { setConfirmPassword(e.target.value); setError(''); }}
              className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm"
              placeholder="••••••••"
              required
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl hover:bg-brand-600 disabled:opacity-50 transition shadow-md shadow-brand-500/20"
          >
            {loading ? 'Guardando...' : 'Cambiar contraseña'}
          </button>
        </form>
        {volver}
      </div>
    </div>
  );
}
