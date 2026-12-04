'use client';

import { Plus, X, Users, Clock, Info } from 'lucide-react';
import { aviso } from '@/lib/haptics';
import { DISCOUNT_TYPES, WEEKDAYS, tierLabel, type CampaignTier, type DiscountType } from '@/lib/offers';

export interface OfferDraft {
  tiers: CampaignTier[];
  valid_weekdays: number[] | null;
  valid_from_time: string;
  valid_until_time: string;
  max_redemptions_total: string;
  terms: string;
}

export const emptyOffer: OfferDraft = {
  tiers: [{ min_people: 1, discount_type: 'percent', discount_value: 10, label: null }],
  valid_weekdays: null,
  valid_from_time: '',
  valid_until_time: '',
  max_redemptions_total: '',
  terms: '',
};

/**
 * Editor de la oferta: escalones por tamaño de grupo + condiciones.
 *
 * Reemplaza al campo `price_text` de texto libre, que nadie podía
 * interpretar. Con esto la promo del ejemplo —"café 45% off si vienen 3 o
 * más hasta las 19"— queda expresada en datos: un escalón de 3 personas al
 * 45% y una franja horaria que termina a las 19:00.
 */
export function OfferEditor({
  value,
  onChange,
  maxTiers = 1,
  planName,
}: {
  value: OfferDraft;
  onChange: (next: OfferDraft) => void;
  maxTiers?: number;
  planName?: string;
}) {
  const set = (patch: Partial<OfferDraft>) => onChange({ ...value, ...patch });

  const setTier = (i: number, patch: Partial<CampaignTier>) => {
    const tiers = value.tiers.map((t, idx) => (idx === i ? { ...t, ...patch } : t));
    set({ tiers });
  };

  const addTier = () => {
    const last = value.tiers.at(-1);
    // El siguiente tamaño libre: proponer uno repetido era la forma más
    // fácil de terminar con dos escalones de "3 personas".
    const used = new Set(value.tiers.map(t => t.min_people));
    let next = Math.max(1, ...value.tiers.map(t => t.min_people || 0)) + 2;
    while (used.has(next)) next++;
    set({
      tiers: [...value.tiers, {
        min_people: next,
        discount_type: last?.discount_type ?? 'percent',
        discount_value: Math.min(70, (last?.discount_value ?? 10) + 15),
        label: null,
      }],
    });
  };

  const removeTier = (i: number) =>
    set({ tiers: value.tiers.filter((_, idx) => idx !== i) });

  const toggleDay = (d: number) => {
    const cur = value.valid_weekdays ?? [0, 1, 2, 3, 4, 5, 6];
    const next = cur.includes(d) ? cur.filter(x => x !== d) : [...cur, d].sort();
    // Sacar el último día dejaba `[]`, que la base rechaza
    // (campaigns_valid_weekdays_ck) y que no significa nada: una promo que
    // no aplica ningún día. Al menos uno tiene que quedar.
    if (next.length === 0) { void aviso(); return; }
    set({ valid_weekdays: next.length === 7 ? null : next });
  };

  // Tamaños repetidos, para marcarlos en rojo mientras se edita.
  const counts = new Map<number, number>();
  value.tiers.forEach(t => counts.set(t.min_people, (counts.get(t.min_people) ?? 0) + 1));

  const canAdd = value.tiers.length < maxTiers;
  const days = value.valid_weekdays ?? [0, 1, 2, 3, 4, 5, 6];

  return (
    <div className="space-y-5">
      {/* ── Escalones ── */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="text-sm font-medium text-ink-soft">🎁 Beneficio según el grupo</label>
          {canAdd ? (
            <button type="button" onClick={addTier}
              className="flex items-center gap-1 text-xs font-medium text-brand-500 bg-brand-50 px-3 min-h-[44px] rounded-full">
              <Plus size={12} /> Escalón
            </button>
          ) : maxTiers === 1 ? (
            <span className="text-[0.65rem] text-faint">
              {planName ? `Plan ${planName}: 1 escalón` : '1 escalón'}
            </span>
          ) : null}
        </div>

        <p className="text-xs text-faint mb-3 flex items-start gap-1.5">
          <Info size={12} className="mt-0.5 shrink-0" />
          Cuanto más grande el grupo, mejor el beneficio. Es lo que empuja a la gente
          a invitar a otros en vez de venir sola.
        </p>

        <div className="space-y-2">
          {value.tiers.map((tier, i) => {
            const typeInfo = DISCOUNT_TYPES.find(t => t.value === tier.discount_type);
            const dup = tier.min_people > 0 && (counts.get(tier.min_people) ?? 0) > 1;
            const overPercent = tier.discount_type === 'percent' && (tier.discount_value ?? 0) > 100;
            return (
              <div key={i} className="bg-canvas rounded-xl p-3 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Users size={14} className="text-faint shrink-0" />
                  {/* Con `parseInt(...) || 1` el campo no se podía vaciar: al
                      borrar el número volvía a aparecer un 1 y para poner
                      "4" había que pelearse con el cursor. Vacío = 0
                      mientras se edita, y validateOffer() lo frena. */}
                  <input
                    type="number" min={1} max={50} inputMode="numeric"
                    aria-label="Cantidad mínima de personas"
                    value={tier.min_people > 0 ? tier.min_people : ''}
                    onChange={e => {
                      const n = parseInt(e.target.value);
                      setTier(i, { min_people: Number.isFinite(n) ? Math.min(50, Math.max(0, n)) : 0 });
                    }}
                    className={`w-16 px-2 py-2 rounded-lg border text-sm text-center ${dup || tier.min_people < 1 ? 'border-red-400' : 'border-line-strong'}`}
                  />
                  <span className="text-sm text-muted flex-1">
                    {tier.min_people === 1 ? 'persona o más' : 'personas o más'}
                  </span>
                  {value.tiers.length > 1 && (
                    <button type="button" onClick={() => removeTier(i)} aria-label="Quitar escalón" className="-m-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint hover:text-red-400">
                      <X size={14} />
                    </button>
                  )}
                </div>

                <div className="flex gap-2">
                  <select
                    value={tier.discount_type}
                    onChange={e => setTier(i, {
                      discount_type: e.target.value as DiscountType,
                      discount_value: DISCOUNT_TYPES.find(t => t.value === e.target.value)?.needsValue
                        ? (tier.discount_value ?? 10) : null,
                    })}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-line-strong text-sm bg-surface"
                  >
                    {DISCOUNT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>

                  {typeInfo?.needsValue && (
                    <input
                      type="number" min={0} max={tier.discount_type === 'percent' ? 100 : undefined}
                      inputMode="decimal"
                      aria-label={tier.discount_type === 'percent' ? 'Porcentaje de descuento' : 'Monto de descuento'}
                      value={tier.discount_value ?? ''}
                      onChange={e => {
                        const n = parseFloat(e.target.value);
                        setTier(i, { discount_value: Number.isFinite(n) ? n : null });
                      }}
                      className={`w-24 px-2.5 py-1.5 rounded-lg border text-sm ${overPercent ? 'border-red-400' : 'border-line-strong'}`}
                      placeholder={tier.discount_type === 'percent' ? '45' : '1500'}
                    />
                  )}
                </div>

                <p className="text-[0.7rem] text-faint">
                  El cliente ve: <b className="text-brand-600">
                    {tierLabel(tier.discount_type, tier.discount_value)}
                  </b>
                  {tier.min_people > 1 && ` viniendo ${tier.min_people} o más`}
                </p>
                {dup && <p className="text-[0.7rem] text-red-500">Ya hay otro escalón para {tier.min_people}.</p>}
                {overPercent && <p className="text-[0.7rem] text-red-500">El descuento no puede pasar del 100%.</p>}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Días ── */}
      <div>
        <label className="block text-sm font-medium text-ink-soft mb-2">📅 Días que aplica</label>
        <div className="flex gap-1">
          {WEEKDAYS.map(d => {
            const on = days.includes(d.value);
            return (
              <button key={d.value} type="button" onClick={() => toggleDay(d.value)}
                title={d.label} aria-label={d.label} aria-pressed={on}
                className={`flex-1 max-w-[44px] min-h-[44px] rounded-full text-xs font-bold transition ${
                  on ? 'bg-brand-500 text-white' : 'bg-subtle text-faint'
                }`}>
                {d.short}
              </button>
            );
          })}
        </div>
        {value.valid_weekdays === null && (
          <p className="text-[0.7rem] text-faint mt-1.5">Todos los días</p>
        )}
      </div>

      {/* ── Franja horaria ── */}
      <div>
        <label className="block text-sm font-medium text-ink-soft mb-2">
          <Clock size={13} className="inline mr-1" /> Franja horaria
        </label>
        <div className="flex items-center gap-2">
          <input type="time" value={value.valid_from_time}
            onChange={e => set({ valid_from_time: e.target.value })}
            className="flex-1 px-3 py-2 rounded-xl border border-line-strong text-sm" />
          <span className="text-faint text-sm">a</span>
          <input type="time" value={value.valid_until_time}
            onChange={e => set({ valid_until_time: e.target.value })}
            className="flex-1 px-3 py-2 rounded-xl border border-line-strong text-sm" />
        </div>
        <p className="text-[0.7rem] text-faint mt-1.5">
          Dejalo vacío para que aplique a cualquier hora. Ideal para llenar las
          horas flojas: &quot;hasta las 19&quot; mueve gente a la tarde.
        </p>
      </div>

      {/* ── Cupo ── */}
      <div>
        <label className="block text-sm font-medium text-ink-soft mb-1">🎟️ Cupo total (opcional)</label>
        <input type="number" min={1} value={value.max_redemptions_total}
          onChange={e => set({ max_redemptions_total: e.target.value })}
          placeholder="Sin límite"
          className="w-full px-4 py-2.5 rounded-xl border border-line-strong text-sm" />
        <p className="text-[0.7rem] text-faint mt-1.5">
          Cuántas veces se puede canjear en total. Un cupo chico genera urgencia.
        </p>
      </div>

      {/* ── Letra chica ── */}
      <div>
        <label className="block text-sm font-medium text-ink-soft mb-1">📋 Condiciones</label>
        <textarea value={value.terms} rows={2}
          onChange={e => set({ terms: e.target.value })}
          placeholder="Ej: No acumulable con otras promos. No incluye bebidas alcohólicas."
          className="w-full px-4 py-2.5 rounded-xl border border-line-strong text-sm" />
      </div>
    </div>
  );
}
