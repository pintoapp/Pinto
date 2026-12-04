'use client';

import { useState, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { ArrowLeft, Flag } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useMutation } from '@tanstack/react-query';
import { PageSpinner } from '@/components/shared/PageSpinner';

const REASONS = [
  { value: 'inappropriate', label: '🚫 Contenido inapropiado' },
  { value: 'harassment', label: '😤 Acoso o amenazas' },
  { value: 'spam', label: '📧 Spam o publicidad' },
  { value: 'fake', label: '🎭 Perfil falso' },
  { value: 'dangerous', label: '⚠️ Actividad peligrosa' },
  { value: 'other', label: '💬 Otro motivo' },
] as const;

const TARGET_TYPES = ['user', 'plan', 'photo', 'business'] as const;
type TargetType = typeof TARGET_TYPES[number];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "Perfil falso" no tiene sentido para un negocio o una foto.
const FAKE_LABEL: Record<TargetType, string> = {
  user: '🎭 Perfil falso',
  plan: '🎭 Plan falso o engañoso',
  photo: '🎭 Foto falsa o robada',
  business: '🎭 El negocio no existe o la promo es mentira',
};

function ReportarInner() {
  const searchParams = useSearchParams();
  // 'business' desde 020: los negocios se publican sin revisión previa, así
  // que poder denunciarlos dejó de ser opcional.
  const rawType = searchParams.get('type') || 'user';
  const targetType = (TARGET_TYPES as readonly string[]).includes(rawType) ? rawType as TargetType : null;
  const targetId = searchParams.get('id') || '';
  const validTarget = !!targetType && UUID_RE.test(targetId);
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [success, setSuccess] = useState(false);

  // Antes, sin sesión, la mutación salía sin hacer nada pero igual
  // disparaba onSuccess: la persona veía "Reporte enviado" y no se había
  // guardado nada. Ahora sin sesión no se llega a este botón, y si igual
  // pasa, es un error.
  const report = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error('Iniciá sesión para enviar el reporte');
      if (!reason) throw new Error('Elegí un motivo');
      if (!validTarget) throw new Error('No sabemos qué querés reportar. Volvé y tocá "Denunciar" de nuevo.');
      const { error } = await supabase.from('user_reports').insert({
        reporter_id: user.id, target_type: targetType, target_id: targetId,
        reason, description: description.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => setSuccess(true),
  });

  if (authLoading) return <PageSpinner />;

  if (!user) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-5xl mb-4">🔐</p>
      <h2 className="text-lg font-bold mb-2">Iniciá sesión para reportar</h2>
      <p className="text-muted text-sm mb-6">Los reportes se hacen con tu cuenta para que no se puedan usar para molestar a nadie.</p>
      <Link href="/login" className="px-6 min-h-[44px] flex items-center bg-brand-500 text-white rounded-xl font-medium">Iniciar sesión</Link>
      <button onClick={() => router.back()} className="mt-2 min-h-[44px] px-4 text-sm text-faint">Volver</button>
    </div>
  );

  if (!validTarget) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-5xl mb-4">🤔</p>
      <h2 className="text-lg font-bold mb-2">No sabemos qué querés reportar</h2>
      <p className="text-muted text-sm mb-6">Volvé y tocá &quot;Denunciar&quot; de nuevo desde lo que querés reportar.</p>
      <button onClick={() => router.back()} className="px-6 min-h-[44px] bg-brand-500 text-white rounded-xl font-medium">Volver</button>
    </div>
  );

  if (success) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-5xl mb-4">✅</p>
      <h2 className="text-lg font-bold mb-2">Reporte enviado</h2>
      <p className="text-muted text-sm mb-6">Vamos a revisarlo lo antes posible. Gracias por cuidar la comunidad 💛</p>
      <button onClick={() => router.back()} className="px-6 min-h-[44px] py-2.5 bg-brand-500 text-white rounded-xl font-medium">Volver</button>
    </div>
  );

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => router.back()} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <div>
          <h1 className="text-lg font-display font-bold">🚩 Reportar</h1>
          <p className="text-xs text-muted">Ayudanos a mantener Pintó seguro</p>
        </div>
      </header>

      <div className="px-4 space-y-4">
        <p className="text-sm text-muted">¿Por qué querés reportar?</p>
        <div className="space-y-2">
          {REASONS.map(r => (
            <button key={r.value} onClick={() => setReason(r.value)} aria-pressed={reason === r.value}
              className={`w-full min-h-[44px] text-left p-3 rounded-xl border text-sm font-medium transition ${
                reason === r.value ? 'border-brand-400 bg-brand-50 text-brand-700' : 'border-line-strong text-ink-soft'
              }`}>
              {r.value === 'fake' ? FAKE_LABEL[targetType!] : r.label}
            </button>
          ))}
        </div>

        <textarea
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder="Contanos más detalles (opcional)..."
          className="w-full px-4 py-3 rounded-xl border border-line-strong text-sm outline-none focus:border-brand-400"
          rows={3}
        />

        {report.isError && (
          <div className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl">
            {(report.error as any)?.code === '23505' || (report.error as any)?.message?.includes('unique')
              ? 'Ya reportaste esto anteriormente'
              : (report.error as any)?.message || 'Error al enviar reporte'}
          </div>
        )}

        <button onClick={() => report.mutate()} disabled={!reason || report.isPending}
          className="w-full min-h-[48px] py-3 bg-red-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md">
          {report.isPending ? 'Enviando...' : '🚩 Enviar reporte'}
        </button>
      </div>
    </div>
  );
}

export default function ReportarPage() {
  return <Suspense fallback={<PageSpinner />}><ReportarInner /></Suspense>;
}
