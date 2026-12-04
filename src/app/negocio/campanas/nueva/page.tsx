'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BusinessLimits, CampaignType } from '@/types/database';
import { OfferEditor, emptyOffer, type OfferDraft } from '@/components/shared/OfferEditor';
import { useMyBusiness } from '@/lib/business';
import { validateOffer, tiersPayload } from '@/lib/offers';
import { moderateAll } from '@/lib/moderation';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { exito, error as hapticError } from '@/lib/haptics';

const TYPES: { value: CampaignType; label: string; desc: string }[] = [
  { value: 'promo', label: '🏷️ Promo simple', desc: 'Descuento o beneficio directo' },
  { value: 'group_promo', label: '👥 Promo grupal', desc: 'Beneficio por venir en grupo' },
  { value: 'event', label: '🎉 Evento', desc: 'Actividad o evento especial' },
  { value: 'time_slot', label: '⏰ Franja horaria', desc: 'Beneficio en horarios específicos' },
];

export default function NuevaCampanaPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // "Grupo mínimo" ya no es un campo suelto: lo define el escalón más chico
  // de la escalera (ver create_campaign_with_tiers). El campo que había se
  // ignoraba al guardar y confundía.
  const [form, setForm] = useState({
    title: '', short_description: '', full_description: '', type: 'promo' as CampaignType,
    starts_at: '', ends_at: '', max_capacity: '',
    price_text: '', is_free: false, requires_reservation: false,
  });

  const [offer, setOffer] = useState<OfferDraft>(emptyOffer);

  const { business, isLoading: loadingBusiness, error: businessError, refetch, isFetching } = useMyBusiness();

  // Los límites del plan los decide la base (business_limits), no el cliente:
  // acá solo se muestran para que el negocio entienda por qué no puede crear
  // otra promo. El trigger enforce_campaign_quota es el que realmente corta.
  const { data: limits } = useQuery({
    queryKey: ['business_limits', business?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('business_limits', { p_business_id: business!.id });
      if (error) throw error;
      return data as BusinessLimits;
    },
    enabled: !!business?.id,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (!form.title.trim() || !form.starts_at || !form.ends_at) { setError('Título, fecha inicio y fin son obligatorios'); return; }
    if (!business) { setError('Primero necesitás crear tu negocio'); return; }
    if (new Date(form.ends_at) <= new Date(form.starts_at)) { setError('La promo tiene que terminar después de empezar'); return; }
    if (form.max_capacity && !(parseInt(form.max_capacity) > 0)) { setError('La capacidad máxima tiene que ser mayor a 0'); return; }

    const offerError = validateOffer(offer);
    if (offerError) { setError(offerError); void hapticError(); return; }

    // La moderación corría en planes y mensajes pero no en las promos, que
    // son lo más visible de la app.
    const mod = moderateAll(form.title, form.short_description, form.full_description, form.price_text, offer.terms);
    if (!mod.ok) { setError(mod.reason); void hapticError(); return; }

    setLoading(true);
    setError('');
    try {
      // Campaña + escalones en una sola llamada: antes eran dos inserts y,
      // si fallaba el segundo, quedaba publicada una promo sin beneficio.
      const { error: rpcError } = await supabase.rpc('create_campaign_with_tiers', {
        p_campaign: {
          business_id: business.id,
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
        p_tiers: tiersPayload(offer.tiers),
      });
      if (rpcError) throw rpcError;

      void exito();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['my_campaigns'] }),
        queryClient.invalidateQueries({ queryKey: ['business_stats'] }),
        queryClient.invalidateQueries({ queryKey: ['business_limits'] }),
      ]);

      router.push('/negocio/campanas');
    } catch (err: any) {
      void hapticError();
      setError(err?.message || 'Error al crear campaña');
      setLoading(false);
    }
  };

  const inputClass = "w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-accent-400 focus:ring-2 focus:ring-accent-100 outline-none transition text-sm";

  if (loadingBusiness) return <PageSpinner />;
  if (businessError || !business) {
    return (
      <div className="max-w-lg mx-auto">
        <QueryState
          isLoading={false}
          error={businessError ?? new Error('Primero necesitás crear tu negocio')}
          onRetry={() => { void refetch(); }}
          isRetrying={isFetching}
        >
          {null}
        </QueryState>
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => router.back()} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <h1 className="text-lg font-display font-bold">Nueva campaña</h1>
      </header>

      <form onSubmit={handleSubmit} className="px-4 space-y-4">
        {error && <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100 break-words">{error}</div>}

        {limits && !limits.can_create && (
          <div className="bg-yellow-50 border border-yellow-200 rounded-xl px-4 py-3">
            <p className="text-sm font-medium text-yellow-800">
              Llegaste al límite de tu plan {limits.plan.name}
            </p>
            <p className="text-xs text-yellow-700 mt-0.5">
              {limits.campaigns.used} de {limits.campaigns.max} promos activas.
              Pausá una desde &quot;Mis promos&quot; o mejorá el plan para publicar más.
            </p>
          </div>
        )}

        {/* Type */}
        <div>
          <label className="block text-sm font-medium text-ink-soft mb-2">Tipo de campaña *</label>
          <div className="grid grid-cols-2 gap-2">
            {TYPES.map(t => (
              <button
                key={t.value}
                type="button"
                aria-pressed={form.type === t.value}
                onClick={() => setForm({ ...form, type: t.value })}
                className={`p-3 rounded-xl border-2 text-left transition ${
                  form.type === t.value ? 'border-accent-500 bg-accent-50' : 'border-line-strong bg-surface'
                }`}
              >
                <p className="text-sm font-medium">{t.label}</p>
                <p className="text-[0.65rem] text-faint">{t.desc}</p>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Título *</label>
          <input type="text" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} className={inputClass} placeholder="Ej: Happy Hour 2x1" maxLength={120} />
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción corta *</label>
          <input type="text" value={form.short_description} onChange={e => setForm({ ...form, short_description: e.target.value })} className={inputClass} placeholder="Una línea que enganche" maxLength={200} />
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción completa</label>
          <textarea value={form.full_description} onChange={e => setForm({ ...form, full_description: e.target.value })} className={inputClass} rows={3} placeholder="Todos los detalles de la campaña" />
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
          <input type="text" value={form.price_text} onChange={e => setForm({ ...form, price_text: e.target.value })} className={inputClass} placeholder="Ej: $5.000 x 3 pintas" />
        </div>

        <div className="flex items-center gap-6">
          <label className="flex items-center gap-2 text-sm min-h-[44px]">
            <input type="checkbox" checked={form.is_free} onChange={e => setForm({ ...form, is_free: e.target.checked })} className="rounded border-line-strong text-accent-500 focus:ring-accent-400 w-4 h-4" />
            Gratis
          </label>
          <label className="flex items-center gap-2 text-sm min-h-[44px]">
            <input type="checkbox" checked={form.requires_reservation} onChange={e => setForm({ ...form, requires_reservation: e.target.checked })} className="rounded border-line-strong text-accent-500 focus:ring-accent-400 w-4 h-4" />
            Requiere reserva
          </label>
        </div>

        {/* Oferta condicionada: escalones por grupo, días y franja horaria */}
        <div className="pt-2 border-t border-line">
          <OfferEditor
            value={offer}
            onChange={setOffer}
            maxTiers={limits?.max_tiers ?? 1}
            planName={limits?.plan?.name}
          />
        </div>

        <button type="submit" disabled={loading} className="w-full min-h-[48px] py-3 bg-accent-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md shadow-accent-500/20">
          {loading ? 'Creando...' : 'Publicar campaña'}
        </button>
      </form>
    </div>
  );
}
