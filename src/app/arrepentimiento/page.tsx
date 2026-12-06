'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, Undo2 } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { exito, error as hapticError } from '@/lib/haptics';

/**
 * Botón de arrepentimiento (Res. 424/2020; art. 1110 CCyC: 10 días corridos).
 *
 * Tiene que andar sin sesión y sin vueltas: quien quiere arrepentirse puede
 * no tener la app, haber borrado la cuenta o no acordarse la contraseña. El
 * pedido entra por submit_withdrawal (034), que devuelve un número de
 * trámite y les avisa a los admins (pestaña "Arrepentimientos" del panel).
 */

type Asunto = 'business_plan' | 'plus' | 'other';

const ASUNTOS: { v: Asunto; label: string }[] = [
  { v: 'business_plan', label: 'Plan de negocio' },
  { v: 'plus', label: 'Pintó Plus' },
  { v: 'other', label: 'Otro' },
];

export default function ArrepentimientoPage() {
  const { user, profile, role } = useAuth();
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [asunto, setAsunto] = useState<Asunto | null>(null);
  const [detalle, setDetalle] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [codigo, setCodigo] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  // Con sesión, se completa lo que ya sabemos (una sola vez: no pisa lo que
  // la persona escriba después).
  const prellenado = useRef(false);
  useEffect(() => {
    if (prellenado.current || !user) return;
    prellenado.current = true;
    setNombre((n) => n || profile?.full_name || '');
    setEmail((e) => e || user.email || '');
    setAsunto((a) => a ?? (role === 'business' ? 'business_plan' : profile?.is_verified ? 'plus' : null));
  }, [user, profile, role]);

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (nombre.trim().length < 2) { setError('Escribí tu nombre'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Escribí un mail válido'); return; }
    if (!asunto) { setError('Elegí qué contrataste'); return; }
    setEnviando(true);
    setError('');
    try {
      const { data, error: err } = await supabase.rpc('submit_withdrawal', {
        p_full_name: nombre.trim(),
        p_email: email.trim(),
        p_subject: asunto,
        p_detail: detalle.trim() || null,
      });
      if (err) throw new Error(err.message || 'No pudimos registrar tu pedido');
      setCodigo(String(data));
      void exito();
    } catch (ex) {
      void hapticError();
      setError((ex as Error).message || 'No pudimos registrar tu pedido. Probá de nuevo o escribinos a soporte@pinto.app.');
    } finally {
      setEnviando(false);
    }
  };

  const copiar = async () => {
    if (!codigo) return;
    try { await navigator.clipboard.writeText(codigo); setCopiado(true); } catch { /* el código igual se ve */ }
  };

  return (
    <div className="min-h-screen bg-canvas py-8 px-4 pb-24">
      <div className="max-w-lg mx-auto bg-surface rounded-2xl p-6 shadow-sm">
        <div className="w-12 h-12 rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-500 flex items-center justify-center mb-3">
          <Undo2 size={24} aria-hidden />
        </div>
        <h1 className="text-xl font-display font-bold text-ink">Botón de arrepentimiento</h1>

        {codigo ? (
          <div className="mt-4 space-y-4" role="status">
            <div className="rounded-2xl bg-green-50 dark:bg-green-500/10 p-4 text-center">
              <p className="text-sm font-semibold text-green-700 dark:text-green-300 flex items-center justify-center gap-1.5">
                <Check size={18} aria-hidden /> Recibimos tu pedido
              </p>
              <p className="mt-3 text-xs text-muted">Tu número de trámite es</p>
              <p className="mt-1 font-mono text-2xl font-bold text-ink selectable">{codigo}</p>
              <button onClick={() => void copiar()} className="mt-2 min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600">
                {copiado ? <><Check size={16} aria-hidden /> Copiado</> : <><Copy size={16} aria-hidden /> Copiar número</>}
              </button>
            </div>
            <p className="text-sm text-ink-soft">
              Te respondemos por mail en un plazo de 24 h hábiles a <b className="break-all">{email.trim().toLowerCase()}</b>.
              Guardá el número por si necesitás consultarnos.
            </p>
          </div>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted">
              Si contrataste un plan de negocio o Pintó Plus, tenés <b className="text-ink-soft">10 días corridos</b> desde
              la contratación para arrepentirte, <b className="text-ink-soft">sin costo</b> y sin dar explicaciones.
              Completá esto y te damos un número de trámite. Si ya se te cobró, te devolvemos el importe.
            </p>

            <form onSubmit={enviar} className="mt-5 space-y-4" noValidate>
              <div>
                <label htmlFor="arr-nombre" className="block text-sm font-medium text-ink-soft mb-1">Nombre y apellido</label>
                <input id="arr-nombre" type="text" value={nombre} autoComplete="name" maxLength={120}
                  onChange={(e) => { setNombre(e.target.value); setError(''); }}
                  className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface text-ink outline-none focus:border-brand-400" />
              </div>
              <div>
                <label htmlFor="arr-email" className="block text-sm font-medium text-ink-soft mb-1">Mail</label>
                <input id="arr-email" type="email" value={email} autoComplete="email" inputMode="email" maxLength={200}
                  onChange={(e) => { setEmail(e.target.value); setError(''); }}
                  className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface text-ink outline-none focus:border-brand-400" />
              </div>
              <fieldset>
                <legend className="block text-sm font-medium text-ink-soft mb-1.5">¿Qué contrataste?</legend>
                <div className="grid grid-cols-3 gap-2">
                  {ASUNTOS.map(({ v, label }) => (
                    <button key={v} type="button" onClick={() => { setAsunto(v); setError(''); }} aria-pressed={asunto === v}
                      className={`min-h-[48px] px-2 rounded-xl text-sm font-semibold border transition ${
                        asunto === v ? 'bg-brand-500 border-brand-500 text-white' : 'bg-surface border-line-strong text-ink-soft'
                      }`}>
                      {label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <div>
                <label htmlFor="arr-detalle" className="block text-sm font-medium text-ink-soft mb-1">
                  Detalle <span className="text-faint font-normal">(opcional)</span>
                </label>
                <textarea id="arr-detalle" value={detalle} maxLength={1000} rows={3}
                  onChange={(e) => setDetalle(e.target.value)}
                  placeholder="Por ejemplo: el nombre del negocio o la fecha en que contrataste"
                  className="w-full px-4 py-3 rounded-xl border border-line-strong bg-surface text-ink outline-none focus:border-brand-400 resize-none" />
              </div>

              {error && (
                <p role="alert" className="text-sm text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2 break-words">{error}</p>
              )}

              <button type="submit" disabled={enviando}
                className="w-full min-h-[52px] rounded-xl bg-brand-500 text-white font-bold disabled:opacity-60 active:scale-[0.98] transition">
                {enviando ? 'Enviando…' : 'Enviar pedido de arrepentimiento'}
              </button>
            </form>
          </>
        )}

        <div className="mt-6 pt-4 border-t border-line text-xs text-faint space-y-1.5">
          <p>¿Querés dar de baja una suscripción en vez de revocarla? Usá el <Link href="/baja" className="underline">Botón de baja</Link>.</p>
          <p>¿Dudas? Escribinos a <b>soporte@pinto.app</b>. <Link href="/terminos" className="underline">Términos y condiciones</Link>.</p>
        </div>
      </div>
    </div>
  );
}
