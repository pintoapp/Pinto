'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, MapPin, X, Loader2, Search } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapaUbicacion, type Pin } from '@/components/negocio/MapaUbicacion';
import { sb } from '@/lib/sb';
import { useMyBusiness, MY_BUSINESS_KEY } from '@/lib/business';
import { moderateAll } from '@/lib/moderation';
import { RUBRO_KINDS, RUBROS, kindDe, rubroDe, type RubroKind } from '@/lib/rubro';
import type { BusinessCategory } from '@/types/database';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { exito, error as hapticError } from '@/lib/haptics';

export default function NuevoNegocioPage() {
  const router = useRouter();
  const { user, refreshProfile } = useAuth();
  const { business: existing, isLoading: loadingExisting } = useMyBusiness();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    name: '', description: '', phone: '', whatsapp: '', instagram: '',
    category_id: '',
  });

  // Ubicación (la marca MapaUbicacion)
  const [pin, setPin] = useState<Pin | null>(null);
  const [address, setAddress] = useState('');

  const { data: categories } = useQuery({
    queryKey: ['business_categories'],
    queryFn: async () => {
      const data = await sb(supabase.from('business_categories').select('*').eq('is_active', true).order('sort_order'));
      return (data ?? []) as BusinessCategory[];
    },
  });

  // ~50 rubros (035): agrupados por tipo y con un buscador para no tener
  // que recorrer la lista entera en el celular.
  const [buscar, setBuscar] = useState('');
  const grupos = useMemo(() => agruparCategorias(categories ?? [], buscar), [categories, buscar]);
  const elegida = categories?.find(c => c.id === form.category_id) ?? null;
  const rubroElegido = elegida ? rubroDe(elegida) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (loading) return;
    if (!form.name.trim()) { setError('El nombre es obligatorio'); return; }
    if (!form.category_id) { setError('Seleccioná una categoría'); return; }
    if (!user) { router.push('/login'); return; }
    // El nombre y la descripción son lo primero que ve la gente en el
    // mapa y en la ficha: pasaban sin ningún filtro.
    const mod = moderateAll(form.name, form.description, form.instagram);
    if (!mod.ok) { setError(mod.reason); void hapticError(); return; }

    setLoading(true);
    setError('');

    const slug = form.name.trim().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
      + '-' + Date.now().toString(36);

    const payload = {
      owner_user_id: user.id,
      name: form.name.trim(),
      slug,
      description: form.description.trim() || null,
      address: address || null,
      phone: form.phone.trim() || null,
      whatsapp: form.whatsapp.trim() || null,
      instagram: form.instagram.trim() || null,
      category_id: form.category_id,
      // Lo que el rubro suele usar arranca prendido; después se cambia en
      // Ajustes (las columnas mandan, el rubro solo sugiere).
      accepts_bookings: rubroElegido?.reserva.ofrecer ?? true,
      accepts_pickup: rubroElegido?.pedido.ofrecer ?? true,
      city_id: 'c1000000-0000-0000-0000-000000000001',
      zone_id: null,
      latitude: pin?.lat ?? null,
      longitude: pin?.lng ?? null,
      // status ya NO se manda desde el cliente: lo fija el trigger de la
      // base (force_business_unverified, 020).
    };

    try {
      const { error: insertError, data } = await supabase
        .from('businesses')
        .insert(payload)
        .select();

      if (insertError) {
        throw new Error(insertError.message || 'Error en la base de datos');
      }

      // 2. Update user role to business
      const { error: profileError } = await supabase
        .from('profiles')
        .update({ role: 'business' })
        .eq('id', user.id);

      if (profileError) console.warn('[Pinto] Failed to update profile role:', profileError);

      // 3. Refresh profile and invalidate queries
      //
      // Antes se invalidaba ['my_business'], una clave que el panel no
      // usaba: el panel seguía diciendo "Creá tu negocio" y el dueño lo
      // creaba de nuevo. Ahora hay una sola clave (src/lib/business.ts).
      void exito();
      await refreshProfile();
      await queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });

      router.push('/negocio?nuevo=1');
    } catch (err: any) {
      console.error('[Pinto] Create business error:', err);
      void hapticError();
      setError(err?.message || 'Error al crear el negocio');
      setLoading(false);
    }
  };

  if (loadingExisting) return <PageSpinner />;

  // Ya tiene uno: crear otro era justamente como aparecían los duplicados.
  // La base ahora también lo impide (023), pero mejor no llegar al error.
  if (existing) {
    return (
      <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
        <p className="text-5xl mb-3">🏪</p>
        <p className="font-medium text-ink mb-1">Ya tenés un negocio: {existing.name}</p>
        <p className="text-sm text-muted mb-6">Cada cuenta puede tener un solo negocio.</p>
        <button onClick={() => router.replace('/negocio')}
          className="px-6 min-h-[44px] bg-accent-500 text-white rounded-xl font-medium shadow-md">Ir a mi negocio</button>
      </div>
    );
  }

  const inputClass = "w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-accent-400 focus:ring-2 focus:ring-accent-100 outline-none transition text-sm";

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => router.back()} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <h1 className="text-lg font-display font-bold">Crear mi negocio</h1>
      </header>

      <form onSubmit={handleSubmit} className="px-4 space-y-4">
        {error && (
          <div className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100 flex items-center justify-between">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} aria-label="Cerrar error" className="-m-2 min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"><X size={14} /></button>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Nombre del negocio *</label>
          <input type="text" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inputClass} placeholder="Ej: Café Central" maxLength={80} />
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Categoría *</label>
          <div className="relative mb-2">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint pointer-events-none" aria-hidden />
            <input
              type="search"
              value={buscar}
              onChange={e => setBuscar(e.target.value)}
              className={`${inputClass} pl-9`}
              placeholder="Buscar rubro: peluquería, ropa, hotel…"
              aria-label="Buscar rubro"
            />
          </div>
          <select value={form.category_id} onChange={e => setForm({ ...form, category_id: e.target.value })} className={inputClass}>
            <option value="">
              {buscar.trim() && !grupos.length ? 'No encontramos ese rubro: probá con otra palabra o elegí «Otro»' : 'Seleccioná una categoría'}
            </option>
            {/* La elegida se mantiene aunque el buscador la deje afuera. */}
            {elegida && !grupos.some(([, cs]) => cs.some(c => c.id === elegida.id)) && (
              <option value={elegida.id}>{elegida.icon} {elegida.name}</option>
            )}
            {grupos.map(([kind, cs]) => (
              <optgroup key={kind} label={RUBROS[kind].grupo}>
                {cs.map(c => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
              </optgroup>
            ))}
          </select>
          {rubroElegido && (
            <p className="text-xs text-muted mt-1.5">
              En tu página vas a tener «{rubroElegido.catalogo}»
              {rubroElegido.reserva.ofrecer ? <> y el botón «{rubroElegido.reserva.accion}»</> : null}
              {rubroElegido.pedido.ofrecer ? <>, y te van a poder {rubroElegido.pedido.accion.toLowerCase()}</> : null}
              . Lo cambiás cuando quieras en Ajustes.
            </p>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Descripción</label>
          <textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className={inputClass} rows={3} placeholder="Contanos sobre tu negocio" />
        </div>

        {/* MAP */}
        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">
            <MapPin size={14} className="inline mr-1" /> Ubicación
          </label>

          <MapaUbicacion onChange={(p, a) => { setPin(p); setAddress(a); }} />
          {address && (
            <div className="mt-2 bg-green-50 border border-green-100 rounded-xl px-3 py-2">
              <p className="text-xs text-green-700 font-medium flex items-center gap-1">
                <MapPin size={12} /> {address}
              </p>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">Teléfono</label>
            <input type="tel" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} className={inputClass} placeholder="3834-000000" />
          </div>
          <div>
            <label className="block text-sm font-medium text-ink-soft mb-1">WhatsApp</label>
            <input type="tel" value={form.whatsapp} onChange={e => setForm({ ...form, whatsapp: e.target.value })} className={inputClass} placeholder="3834-000000" />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-ink-soft mb-1">Instagram</label>
          <input type="text" value={form.instagram} onChange={e => setForm({ ...form, instagram: e.target.value })} className={inputClass} placeholder="@tunegocio" />
        </div>

        <button type="submit" disabled={loading}
          className="w-full py-3.5 bg-accent-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md shadow-accent-500/20 transition hover:bg-accent-600">
          {loading ? (
            <span className="flex items-center justify-center gap-2">
              <Loader2 size={16} className="animate-spin" /> Creando...
            </span>
          ) : 'Crear negocio 🚀'}
        </button>
      </form>
    </div>
  );
}

/** Sin tildes ni mayúsculas, para buscar "peluqueria" y encontrar "Peluquería". */
const normalizar = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

/**
 * Las categorías por tipo (Gastronomía, Tiendas, Servicios, Actividades),
 * cada grupo en su sort_order, filtradas por el buscador (nombre, slug o
 * palabras del rubro: "turno" encuentra las peluquerías, "habitación" los
 * hoteles).
 */
function agruparCategorias(cats: BusinessCategory[], buscar: string): [RubroKind, BusinessCategory[]][] {
  const q = normalizar(buscar);
  const porKind = new Map<RubroKind, BusinessCategory[]>();
  for (const c of cats) {
    if (q) {
      const r = rubroDe(c);
      const texto = normalizar([c.name, c.slug, r.grupo, r.catalogo, r.reserva.accion].join(' '));
      if (!texto.includes(q)) continue;
    }
    const k = kindDe(c);
    if (!porKind.has(k)) porKind.set(k, []);
    porKind.get(k)!.push(c);
  }
  return RUBRO_KINDS
    .filter(k => porKind.has(k))
    .map(k => [k, porKind.get(k)!.slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))]);
}
