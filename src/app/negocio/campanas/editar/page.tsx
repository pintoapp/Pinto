'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { ArrowLeft, Trash2, Save, Loader2, AlertCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { BusinessLimits, Campaign, CampaignType } from '@/types/database';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { OfferEditor, emptyOffer, type OfferDraft } from '@/components/shared/OfferEditor';
import { useMyBusiness } from '@/lib/business';
import { validateOffer, tiersPayload, type CampaignTier } from '@/lib/offers';
import { moderateAll } from '@/lib/moderation';
import { sb } from '@/lib/sb';
import { exito, error as hapticError } from '@/lib/haptics';

const TYPES: { value: CampaignType; label: string; desc: string }[] = [
  { value: 'promo', label: '🏷️ Promo simple', desc: 'Descuento o beneficio directo' },
  { value: 'group_promo', label: '👥 Promo grupal', desc: 'Beneficio por venir en grupo' },
  { value: 'event', label: '🎉 Evento', desc: 'Actividad o evento especial' },
  { value: 'time_slot', label: '⏰ Franja horaria', desc: 'Beneficio en horarios específicos' },
];

/**
 * Un <input type="datetime-local"> trabaja en hora LOCAL.
 * Antes se lo llenaba con `new Date(x).toISOString().slice(0,16)`, que
 * devuelve UTC: en Argentina (UTC-3) la campaña se mostraba 3 horas más
 * tarde de lo real, y al guardar se volvía a correr otras 3 horas. Cada
 * edición desplazaba el horario un poco más.
 */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** "19:00:00" de la base → "19:00" del <input type="time">. */
const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : '');

function EditarCampanaInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const id = searchParams.get('id');
  const queryClient = useQueryClient();
  const { business, isLoading: loadingBusiness, error: businessError } = useMyBusiness();

  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [form, setForm] = useState({
    title: '', short_description: '', full_description: '', type: 'promo' as CampaignType,
    starts_at: '', ends_at: '', max_capacity: '',
    price_text: '', is_free: false, requires_reservation: false,
  });
  // Antes esta pantalla no tenía editor de la oferta: una promo publicada
  // con el escalón o la franja horaria mal cargados no se podía corregir,
  // había que borrarla y crearla de nuevo (perdiendo reservas y métricas).
  const [offer, setOffer] = useState<OfferDraft>(emptyOffer);

  const { data, isLoading: isLoadingCampaign, error: campaignError, refetch, isFetching } = useQuery({
    queryKey: ['campaign_edit', id],
    queryFn: async () => {
      // sb() convierte PGRST116 (no hay fila) en null: "no existe" es un
      // estado, no un error. Un corte de red sí es error y se muestra como tal.
      const campaign = await sb(supabase.from('campaigns').select('*').eq('id', id!).maybeSingle());
      if (!campaign) return null;
      const tiers = await sb(supabase.from('campaign_tiers').select('*').eq('campaign_id', id!).order('min_people'));
      return { campaign: campaign as Campaign & { terms?: string | null }, tiers: (tiers ?? []) as CampaignTier[] };
    },
    enabled: !!id,
  });
  const campaign = data?.campaign ?? null;

  const { data: limits } = useQuery({
    queryKey: ['business_limits', business?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_limits', { p_business_id: business!.id });
      if (error) throw error;
      return data as BusinessLimits;
    },
    enabled: !!business?.id,
  });

  useEffect(() => {
    if (!data?.campaign) return;
    const c = data.campaign;
    setForm({
      title: c.title,
      short_description: c.short_description,
      full_description: c.full_description || '',
      type: c.type,
      starts_at: toLocalInput(c.starts_at),
      ends_at: toLocalInput(c.ends_at),
      max_capacity: c.max_capacity?.toString() || '',
      price_text: c.price_text || '',
      is_free: c.is_free,
      requires_reservation: c.requires_reservation,
    });
    setOffer({
      tiers: data.tiers.length
        ? data.tiers.map(t => ({
            min_people: t.min_people,
            discount_type: t.discount_type,
            discount_value: t.discount_value == null ? null : Number(t.discount_value),
            label: t.label,
          }))
        : emptyOffer.tiers,
      valid_weekdays: c.valid_weekdays?.length ? c.valid_weekdays : null,
      valid_from_time: hhmm(c.valid_from_time),
      valid_until_time: hhmm(c.valid_until_time),
      max_redemptions_total: c.max_redemptions_total?.toString() ?? '',
      terms: c.terms ?? '',
    });
  }, [data]);

  const updateMutation = useMutation({
    mutationFn: async () => {
      if (!id) return;
      if (!form.title.trim() || !form.starts_at || !form.ends_at) throw new Error('Título, fecha inicio y fin son obligatorios');
      if (new Date(form.ends_at) <= new Date(form.starts_at)) throw new Error('La promo tiene que terminar después de empezar');
      const offerError = validateOffer(offer);
      if (offerError) throw new Error(offerError);
      const mod = moderateAll(form.title, form.short_description, form.full_description, form.price_text, offer.terms);
      if (!mod.ok) throw new Error(mod.reason);

      // Datos + condiciones + escalones en una sola llamada (todo o nada).
      const { error } = await supabase.rpc('update_campaign_tiers', {
        p_campaign_id: id,
        p_tiers: tiersPayload(offer.tiers),
        p_campaign: {
          title: form.title.trim(),
          short_description: form.short_description.trim(),
          full_description: form.full_description.trim() || null,
          type: form.type,
          starts_at: new Date(form.starts_at).toISOString(),
          ends_at: new Date(form.ends_at).toISOString(),
          max_capacity: form.max_capacity ? parseInt(form.max_capacity) : null,
          price_text: form.price_text.trim() || null,
          is_free: form.is_free,
          requires_reservation: form.requires_reservation,
          valid_weekdays: offer.valid_weekdays,
          valid_from_time: offer.valid_from_time || null,
          valid_until_time: offer.valid_until_time || null,
          max_redemptions_total: offer.max_redemptions_total ? parseInt(offer.max_redemptions_total) : null,
          terms: offer.terms.trim() || null,
        },
      });
      if (error) throw error;
    },
    onMutate: () => { setError(''); setSuccess(false); },
    onSuccess: () => {
      void exito();
      setSuccess(true);
      queryClient.invalidateQueries({ queryKey: ['my_campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['campaign_edit', id] });
      queryClient.invalidateQueries({ queryKey: ['campaign_tiers', id] });
      queryClient.invalidateQueries({ queryKey: ['campaign_offer', id] });
      setTimeout(() => setSuccess(false), 3000);
    },
    onError: (err: any) => { void hapticError(); setError(err?.message ?? 'No se pudo guardar'); },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!id) return;
      // .select() para saber si de verdad se borró: con RLS, un DELETE que
      // no matchea ninguna fila "sale bien" y la pantalla volvía como si nada.
      const rows = await sb(supabase.from('campaigns').delete().eq('id', id).select('id'));
      if (!rows?.length) throw new Error('No tenés permiso para borrar esta promo');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['my_campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['business_stats'] });
      queryClient.invalidateQueries({ queryKey: ['business_limits'] });
      router.push('/negocio/campanas');
    },
    onError: (err: any) => {
      setError(`No se pudo eliminar: ${err.message}`);
    },
  });

  // Ver la nota en planes/detalle: sin el id, la query queda deshabilitada
  // y `!id || isLoadingCampaign` dejaba el spinner girando indefinidamente.
  if ((id && isLoadingCampaign) || loadingBusiness) return <PageSpinner />;

  // Un error de red o de RLS NO es "campaña no encontrada": antes se
  // dibujaban igual y el dueño creía que la promo se había borrado.
  if (campaignError || businessError) {
    return (
      <div className="max-w-lg mx-auto">
        <QueryState isLoading={false} error={campaignError ?? businessError} onRetry={() => { void refetch(); }} isRetrying={isFetching}>
          {null}
        </QueryState>
      </div>
    );
  }

  const notMine = !!campaign && !!business && campaign.business_id !== business.id;
  if (!id || !campaign || notMine) return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] text-faint px-6 text-center">
      <p className="text-4xl mb-3">📢</p>
      <p>{!id ? 'No pudimos abrir la campaña' : notMine ? 'Esta campaña no es de tu negocio' : 'Campaña no encontrada'}</p>
      <button onClick={() => router.push('/negocio/campanas')} className="text-brand-500 font-medium mt-3 min-h-[44px] px-4">Ver mis promos</button>
    </div>
  );

  const saving = updateMutation.isPending;
  const inputClass = "w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-accent-400 focus:ring-2 focus:ring-accent-100 outline-none transition text-sm";

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center justify-between px-4 pt-6 pb-4 sticky top-0 bg-surface z-10 border-b border-line">
        <div className="flex items-center gap-3">
          <button onClick={() => router.back()} aria-label="Volver" className="min-w-[44px] min-h-[44px] flex items-center justify-center text-faint hover:bg-subtle rounded-full transition"><ArrowLeft size={20} /></button>
          <h1 className="text-lg font-display font-bold">Gestionar campaña</h1>
        </div>
        <button
          onClick={() => { if (confirm('¿Eliminar esta campaña? No se puede deshacer.')) deleteMutation.mutate(); }}
          disabled={deleteMutation.isPending}
          aria-label="Eliminar campaña"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center text-red-400 hover:bg-red-50 rounded-xl transition disabled:opacity-50"
        >
          <Trash2 size={20} />
        </button>
      </header>

      <form onSubmit={(e) => { e.preventDefault(); if (!saving) updateMutation.mutate(); }} className="px-4 pt-4 space-y-4">
        {error && <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100 flex items-center gap-2 break-words"><AlertCircle size={16} className="shrink-0" />{error}</div>}
        {success && <div className="bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300 text-sm px-4 py-3 rounded-xl border border-green-100">✅ Cambios guardados</div>}

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-2">Tipo de campaña *</label>
          <div className="grid grid-cols-2 gap-2">
            {TYPES.map(t => (
              <button key={t.value} type="button" aria-pressed={form.type === t.value} onClick={() => setForm({ ...form, type: t.value })}
                className={`p-3 rounded-xl border-2 text-left transition ${form.type === t.value ? 'border-accent-500 bg-accent-50' : 'border-line-strong bg-surface'}`}>
                <p className="text-sm font-medium">{t.label}</p>
                <p className="text-[0.65rem] text-faint">{t.desc}</p>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Título *</label>
          <input type="text" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} className={inputClass} maxLength={120} />
        </div>
        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción corta *</label>
          <input type="text" value={form.short_description} onChange={e => setForm({ ...form, short_description: e.target.value })} className={inputClass} maxLength={200} />
        </div>
        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción completa</label>
          <textarea value={form.full_description} onChange={e => setForm({ ...form, full_description: e.target.value })} className={inputClass} rows={3} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Inicio *</label>
            <input type="datetime-local" value={form.starts_at} onChange={e => setForm({ ...form, starts_at: e.target.value })} className={inputClass} />
          </div>
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Fin *</label>
            <input type="datetime-local" value={form.ends_at} onChange={e => setForm({ ...form, ends_at: e.target.value })} className={inputClass} />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Capacidad máxima</label>
          <input type="number" min={1} inputMode="numeric" value={form.max_capacity} onChange={e => setForm({ ...form, max_capacity: e.target.value })} className={inputClass} placeholder="Sin límite" />
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Precio / condiciones</label>
          <input type="text" value={form.price_text} onChange={e => setForm({ ...form, price_text: e.target.value })} className={inputClass} />
        </div>

        <div className="flex items-center gap-6 p-1">
          <label className="flex items-center gap-2 text-sm cursor-pointer min-h-[44px]">
            <input type="checkbox" checked={form.is_free} onChange={e => setForm({ ...form, is_free: e.target.checked })} className="rounded border-line-strong text-accent-500 w-4 h-4" />
            Gratis
          </label>
          <label className="flex items-center gap-2 text-sm cursor-pointer min-h-[44px]">
            <input type="checkbox" checked={form.requires_reservation} onChange={e => setForm({ ...form, requires_reservation: e.target.checked })} className="rounded border-line-strong text-accent-500 w-4 h-4" />
            Requiere reserva
          </label>
        </div>

        <div className="pt-2 border-t border-line">
          <OfferEditor
            value={offer}
            onChange={setOffer}
            // Una promo ya cargada con más escalones que el plan actual se
            // puede seguir editando sin perderlos (la base igual corta al
            // insertar si el plan no da).
            maxTiers={Math.max(limits?.max_tiers ?? 1, data?.tiers.length ?? 1)}
            planName={limits?.plan?.name}
          />
        </div>

        <button type="submit" disabled={saving} className="w-full min-h-[48px] py-4 bg-accent-500 text-white font-bold rounded-xl disabled:opacity-50 shadow-lg shadow-accent-500/25 active:scale-[0.98] transition-all">
          {saving ? <span className="flex items-center justify-center gap-2"><Loader2 className="animate-spin" size={18} /> Guardando...</span>
            : <span className="flex items-center justify-center gap-2"><Save size={18} /> Guardar cambios</span>}
        </button>
      </form>
    </div>
  );
}

export default function EditarCampanaPage() {
  return <Suspense fallback={<PageSpinner />}>
    <EditarCampanaInner />
  </Suspense>;
}
