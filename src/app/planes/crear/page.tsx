'use client';

import { useState, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUserLocation } from '@/lib/geolocation';
import { moderateContent } from '@/lib/moderation';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { today } from '@/lib/dates';
import { error as hapticoError } from '@/lib/haptics';

function CrearPlanInner() {
  const searchParams = useSearchParams();
  const campaignId = searchParams.get('campaign');
  const repeatId = searchParams.get('repeat');
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { location } = useUserLocation();
  const [loading, setLoading] = useState(false);
  // El estado `loading` no alcanza para frenar el doble toque: entre el
  // primer toque y el re-render ya puede entrar el segundo. El ref es
  // sincrónico.
  const enviandoRef = useRef(false);
  const [error, setError] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [form, setForm] = useState({
    title: searchParams.get('title') || '',
    description: searchParams.get('desc') || '',
    plan_date: '', plan_time: '',
    meeting_point: searchParams.get('meeting') || '',
    max_members: searchParams.get('max') || '6',
    visibility: 'public',
  });

  const { data: categories } = useQuery({
    queryKey: ['plan_categories'],
    queryFn: async () => {
      const data = await sb(supabase.from('plan_categories').select('*').order('sort_order'));
      return data ?? [];
    },
  });

  // Pre-fill if creating from campaign
  const { data: campaign } = useQuery({
    queryKey: ['campaign_for_plan', campaignId],
    queryFn: async () => {
      if (!campaignId) return null;
      const data = await sb(supabase.from('campaigns').select('*, business:businesses(name, address)').eq('id', campaignId).single());
      return data;
    },
    enabled: !!campaignId,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (enviandoRef.current) return;
    if (!user) { router.push('/login'); return; }
    if (!form.title.trim() || !form.plan_date) { setError('Título y fecha son obligatorios'); return; }
    // El input tiene min, pero en algunos navegadores se puede tipear igual.
    if (form.plan_date < today()) { setError('La fecha no puede ser anterior a hoy'); return; }

    const max = parseInt(form.max_members, 10);
    if (!Number.isFinite(max) || max < 2 || max > 50) { setError('El grupo tiene que ser de 2 a 50 personas'); return; }

    // Moderación antes de tocar la red: no tiene sentido ir al servidor
    // con un texto que se va a rechazar.
    const titleCheck = moderateContent(form.title);
    if (!titleCheck.ok) { setError(titleCheck.reason); return; }
    if (form.description) {
      const descCheck = moderateContent(form.description);
      if (!descCheck.ok) { setError(descCheck.reason); return; }
    }

    enviandoRef.current = true;
    setLoading(true);
    setError('');

    try {
      /*
       * Plan + membresía del creador en una sola transacción
       * (022_fixes_planes.sql). Antes eran dos inserts: si el segundo
       * fallaba quedaba un plan sin su creador adentro, sin chat ni fotos.
       * El tope de 5 planes activos también se controla ahí, con un lock por
       * usuario: contado desde el cliente, dos toques seguidos pasaban.
       */
      const { data: planId, error: rpcErr } = await supabase.rpc('create_social_plan', {
        p_title: form.title.trim(),
        p_description: form.description || null,
        p_plan_date: form.plan_date,
        p_plan_time: form.plan_time || null,
        p_meeting_point: form.meeting_point || campaign?.business?.address || null,
        p_max_members: max,
        p_visibility: form.visibility,
        p_campaign_id: campaignId || null,
        p_category_id: categoryId || null,
        p_latitude: location?.lat ?? null,
        p_longitude: location?.lng ?? null,
      });

      if (rpcErr) {
        // 23514 = validaciones y límites del servidor, con mensaje para la
        // persona (5 planes activos, límite diario de 018, fecha pasada).
        if (rpcErr.code === '23514' && rpcErr.message) throw new Error(rpcErr.message);
        throw new Error('No se pudo crear el plan. Probá de nuevo.');
      }
      if (!planId) throw new Error('No se pudo crear el plan. Probá de nuevo.');

      // Invalidate queries to ensure fresh data in lists
      queryClient.invalidateQueries({ queryKey: ['social_plans'] });
      queryClient.invalidateQueries({ queryKey: ['my_created_plans'] });

      // replace: volver atrás desde el detalle no tiene que reabrir el
      // formulario ya enviado.
      router.replace(`/planes/detalle?id=${planId as string}`);
      // enviandoRef queda en true a propósito: la pantalla se va.
    } catch (err: any) {
      void hapticoError();
      setError(err?.message || 'Error al crear plan');
      enviandoRef.current = false;
      setLoading(false);
    }
  };

  const inputClass = "w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm";

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button type="button" onClick={() => router.back()} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <div>
          <h1 className="text-lg font-display font-bold">Crear plan</h1>
          {campaign && <p className="text-xs text-accent-600">📢 Basado en: {campaign.title}</p>}
        </div>
      </header>

      <form onSubmit={handleSubmit} className="px-4 space-y-4">
        {error && <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100">{error}</div>}

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Título del plan *</label>
          <input
            type="text"
            value={form.title}
            onChange={e => setForm({ ...form, title: e.target.value })}
            className={inputClass}
            placeholder={campaign ? `Plan para: ${campaign.title}` : 'Ej: Birras después del fútbol'}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción</label>
          <textarea
            value={form.description}
            onChange={e => setForm({ ...form, description: e.target.value })}
            className={inputClass}
            rows={3}
            placeholder="Contá de qué va el plan..."
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Día *</label>
            <input type="date" min={today()} value={form.plan_date} onChange={e => setForm({ ...form, plan_date: e.target.value })} className={inputClass} />
          </div>
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Hora</label>
            <input type="time" value={form.plan_time} onChange={e => setForm({ ...form, plan_time: e.target.value })} className={inputClass} />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Punto de encuentro</label>
          <input
            type="text"
            value={form.meeting_point}
            onChange={e => setForm({ ...form, meeting_point: e.target.value })}
            className={inputClass}
            placeholder={campaign?.business?.address ?? 'Ej: Plaza 25 de Mayo'}
          />
        </div>

        {/* Category */}
        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Categoría</label>
          <div className="flex flex-wrap gap-2">
            {categories?.map((cat: any) => (
              <button key={cat.id} type="button" onClick={() => setCategoryId(categoryId === cat.id ? '' : cat.id)}
                className={`px-3 min-h-[44px] rounded-full text-sm font-medium transition ${categoryId === cat.id ? 'bg-brand-500 text-white' : 'bg-subtle text-muted'}`}>
                {cat.emoji} {cat.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Máx. personas</label>
            <input type="number" value={form.max_members} onChange={e => setForm({ ...form, max_members: e.target.value })} className={inputClass} min="2" max="50" />
          </div>
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Visibilidad</label>
            <select value={form.visibility} onChange={e => setForm({ ...form, visibility: e.target.value })} className={inputClass}>
              <option value="public">🌐 Público</option>
              <option value="private">🔒 Privado</option>
            </select>
          </div>
        </div>

        <button type="submit" disabled={loading}
          className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md shadow-brand-500/20">
          {loading ? 'Creando...' : '🎉 Crear plan'}
        </button>
      </form>
    </div>
  );
}

export default function CrearPlanPage() {
  return <Suspense fallback={<PageSpinner />}><CrearPlanInner /></Suspense>;
}
