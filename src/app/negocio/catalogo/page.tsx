'use client';

import { useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Camera, ImageOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { sbList } from '@/lib/sb';
import { useMyBusiness } from '@/lib/business';
import { useRubro, type Rubro } from '@/lib/rubro';
import { formatMoney, parseMoney } from '@/lib/money';
import { moderateAll } from '@/lib/moderation';
import { aviso, error as hapticError, exito, tap } from '@/lib/haptics';
import { SkeletonLista } from '@/components/shared/Skeleton';
import { CamaraCaptura } from '@/components/media/CamaraCaptura';
import {
  ABOVE_NAV, Banner, BottomSheet, BusinessGate, ConfirmSheet, PageHeader,
  errMsg, prepareImage, uploadBusinessMedia,
} from '@/components/business/kit';

/**
 * Catálogo: la carta del café, la lista de precios del gimnasio, los
 * productos de la tienda, los servicios de la peluquería. Las palabras y las
 * sugerencias salen del rubro (lib/rubro.ts).
 *
 * Es lo que reemplaza a "pasame los precios por WhatsApp": lo que se carga acá
 * es la vidriera de la página del negocio: precios y fotos para que la gente
 * sepa qué hay antes de ir (en Pintó no se vende; se paga en el local). Por eso
 * "disponible" es un interruptor de un toque — cuando se acaban las
 * medialunas a las 11, el dueño lo apaga con una mano mientras atiende.
 */

interface Product {
  id: string;
  business_id: string;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  category: string | null;
  is_available: boolean;
  sort_order: number;
  created_at: string;
}

interface ProductLimits {
  plan: { slug: string; name: string };
  products: { used: number; max: number | null };
}

const SIN_CATEGORIA = 'Sin categoría';

export default function CatalogoPage() {
  const queryClient = useQueryClient();
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const bid = business?.id;
  const rubro = useRubro(business);
  const key = ['products', 'owner', bid] as const;

  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [toDelete, setToDelete] = useState<Product | null>(null);
  const [actionError, setActionError] = useState('');

  const productsQ = useQuery({
    queryKey: key,
    queryFn: () =>
      sbList<Product>(
        supabase.from('products').select('*').eq('business_id', bid!)
          .order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      ),
    enabled: !!bid,
  });

  const limitsQ = useQuery({
    queryKey: ['business_limits', bid],
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc('business_limits', { p_business_id: bid! });
      if (e) throw e;
      return data as ProductLimits;
    },
    enabled: !!bid,
  });

  const products = useMemo(() => productsQ.data ?? [], [productsQ.data]);

  // Grupos en el orden en que aparece cada categoría por primera vez: así
  // mover el primer producto de "Bebidas" arriba también sube la sección.
  const groups = useMemo(() => {
    const map = new Map<string, Product[]>();
    for (const p of products) {
      const cat = p.category?.trim() || SIN_CATEGORIA;
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(p);
    }
    return Array.from(map.entries());
  }, [products]);

  const categories = useMemo(
    () => Array.from(new Set(products.map((p) => p.category?.trim()).filter((c): c is string => !!c))),
    [products],
  );

  const used = limitsQ.data?.products.used ?? products.length;
  const max = limitsQ.data?.products.max ?? null;
  const full = max !== null && used >= max;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: ['business_limits', bid] });
  };

  // Disponible / agotado: optimista. El dueño lo toca con el local lleno y
  // no puede esperar la ida y vuelta para ver si quedó.
  const toggle = useMutation({
    mutationFn: async (p: Product) => {
      const { error: e } = await supabase.from('products').update({ is_available: !p.is_available }).eq('id', p.id);
      if (e) throw e;
    },
    onMutate: async (p) => {
      void tap();
      await queryClient.cancelQueries({ queryKey: key });
      const prev = queryClient.getQueryData<Product[]>(key);
      queryClient.setQueryData<Product[]>(key, (old) =>
        (old ?? []).map((x) => (x.id === p.id ? { ...x, is_available: !p.is_available } : x)));
      return { prev };
    },
    onError: (e, _p, ctx) => {
      void hapticError();
      if (ctx?.prev) queryClient.setQueryData(key, ctx.prev);
      setActionError(errMsg(e, 'No se pudo cambiar la disponibilidad'));
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: key }); },
  });

  /**
   * Reordenar con flechas, no arrastrando.
   *
   * Arrastrar en una lista que además scrollea es una pelea con el dedo en
   * un teléfono chico, y no hay forma accesible de hacerlo. Dos flechas de
   * 44 px hacen lo mismo sin errores. Se renumera toda la lista (de 10 en
   * 10) y se guardan solo las filas que cambiaron.
   */
  const reorder = useMutation({
    mutationFn: async (next: Product[]) => {
      const before = new Map(products.map((p) => [p.id, p.sort_order]));
      const changed = next.filter((p) => before.get(p.id) !== p.sort_order);
      const results = await Promise.all(changed.map((p) =>
        supabase.from('products').update({ sort_order: p.sort_order }).eq('id', p.id)));
      const failed = results.find((r) => r.error);
      if (failed?.error) throw failed.error;
    },
    onMutate: async (next) => {
      await queryClient.cancelQueries({ queryKey: key });
      const prev = queryClient.getQueryData<Product[]>(key);
      queryClient.setQueryData(key, next);
      return { prev };
    },
    onError: (e, _n, ctx) => {
      void hapticError();
      if (ctx?.prev) queryClient.setQueryData(key, ctx.prev);
      setActionError(errMsg(e, 'No se pudo reordenar'));
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: key }); },
  });

  const move = (p: Product, dir: -1 | 1) => {
    // Se mueve dentro de su categoría: saltar a otra sección con una flecha
    // confundía (el producto "desaparecía" de donde estaba).
    const cat = p.category?.trim() || SIN_CATEGORIA;
    const same = products.filter((x) => (x.category?.trim() || SIN_CATEGORIA) === cat);
    const i = same.findIndex((x) => x.id === p.id);
    const j = i + dir;
    if (j < 0 || j >= same.length) return;
    void tap();
    const a = products.findIndex((x) => x.id === same[i].id);
    const b = products.findIndex((x) => x.id === same[j].id);
    const next = [...products];
    [next[a], next[b]] = [next[b], next[a]];
    reorder.mutate(next.map((x, idx) => ({ ...x, sort_order: (idx + 1) * 10 })));
  };

  const remove = useMutation({
    mutationFn: async (p: Product) => {
      const { error: e } = await supabase.from('products').delete().eq('id', p.id);
      if (e) throw e;
    },
    onSuccess: () => { void exito(); setToDelete(null); },
    onError: (e) => { void hapticError(); setActionError(errMsg(e, 'No se pudo borrar')); setToDelete(null); },
    onSettled: invalidate,
  });

  return (
    <div className="max-w-lg mx-auto pb-[calc(9rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader
        title="Catálogo"
        subtitle={max === null ? `${used} ${rubro.itemsPlural}` : `${used} de ${max} ${rubro.itemsPlural}`}
      />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
        skeleton={<div className="px-4"><SkeletonLista cuantos={4} variante="fila" /></div>}
      >
        <div className="px-4 space-y-4">
          {actionError && <Banner tone="error" onClose={() => setActionError('')}>{actionError}</Banner>}

          {max !== null && (
            <div className="rounded-2xl border border-line bg-surface p-3.5 shadow-sm">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-muted">Productos del plan {limitsQ.data?.plan.name ?? 'gratis'}</span>
                <span className={`font-bold ${full ? 'text-yellow-600' : 'text-muted'}`}>{used} / {max}</span>
              </div>
              <div className="w-full bg-subtle rounded-full h-1.5">
                <div className={`h-1.5 rounded-full ${full ? 'bg-yellow-400' : 'bg-accent-500'}`} style={{ width: `${Math.min(100, (used / max) * 100)}%` }} />
              </div>
              {full && (
                <p className="text-xs text-ink-soft mt-2">
                  Llegaste al tope. Con un plan pago cargás todos los que quieras.{' '}
                  <Link href="/negocio/plan/" className="font-semibold text-brand-600 underline">Ver planes</Link>
                </p>
              )}
            </div>
          )}

          {productsQ.isLoading ? (
            <SkeletonLista cuantos={4} variante="fila" />
          ) : productsQ.error ? (
            <Banner tone="error" title="No pudimos cargar tu catálogo">
              <button onClick={() => { void productsQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
            </Banner>
          ) : products.length === 0 ? (
            <div className="text-center py-12 px-4 rounded-3xl border border-dashed border-line-strong bg-surface">
              <p className="text-5xl mb-3">🧾</p>
              <p className="font-display font-bold text-ink">Armá {rubro.tuCatalogo}</p>
              <p className="text-sm text-muted mt-1">
                Cargá lo que ofrecés con precio y foto. Aparece en tu página para que la gente sepa qué
                tenés y cuánto sale antes de ir.
              </p>
              <p className="text-xs text-faint mt-3">Tip: agrupalos por categoría ({rubro.sugerencias.slice(0, 3).join(', ')}…) para que se encuentren fácil.</p>
            </div>
          ) : (
            groups.map(([cat, items]) => (
              <section key={cat}>
                <h2 className="text-xs font-bold uppercase tracking-wide text-faint px-1 mb-2">{cat} · {items.length}</h2>
                <ul className="space-y-2">
                  {items.map((p, i) => (
                    <li key={p.id} className={`flex items-center gap-3 p-2.5 rounded-2xl border border-line bg-surface shadow-sm ${p.is_available ? '' : 'opacity-70'}`}>
                      <button
                        type="button"
                        onClick={() => setEditing(p)}
                        className="flex items-center gap-3 flex-1 min-w-0 text-left min-h-[56px]"
                        aria-label={`Editar ${p.name}`}
                      >
                        {p.image_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.image_url} alt="" className="w-14 h-14 rounded-xl object-cover shrink-0 bg-subtle" loading="lazy" />
                        ) : (
                          <span className="w-14 h-14 rounded-xl bg-subtle flex items-center justify-center text-faint shrink-0"><ImageOff size={18} /></span>
                        )}
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-ink truncate">{p.name}</span>
                          <span className="block text-sm font-bold text-brand-600">{formatMoney(Number(p.price))}</span>
                          {!p.is_available && <span className="block text-[0.65rem] font-bold uppercase text-yellow-600">Agotado</span>}
                        </span>
                      </button>
                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => move(p, -1)}
                          disabled={i === 0 || reorder.isPending}
                          aria-label={`Subir ${p.name}`}
                          className="w-11 h-7 flex items-center justify-center text-muted disabled:opacity-25"
                        >
                          <ArrowUp size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => move(p, 1)}
                          disabled={i === items.length - 1 || reorder.isPending}
                          aria-label={`Bajar ${p.name}`}
                          className="w-11 h-7 flex items-center justify-center text-muted disabled:opacity-25"
                        >
                          <ArrowDown size={16} />
                        </button>
                      </div>
                      <Switch
                        checked={p.is_available}
                        label={p.is_available ? `Marcar ${p.name} como agotado` : `Marcar ${p.name} como disponible`}
                        onChange={() => toggle.mutate(p)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>

        {/* CTA fija por encima de la barra inferior */}
        <div className="fixed inset-x-0 z-30 px-4 pb-3 pointer-events-none" style={{ bottom: ABOVE_NAV }}>
          <div className="max-w-lg mx-auto pointer-events-auto">
            <button
              type="button"
              onClick={() => {
                if (full) { void aviso(); setActionError(`Tu plan permite hasta ${max} productos. Pasate a un plan pago para cargar todos los que quieras.`); return; }
                void tap();
                setEditing('new');
              }}
              className="w-full min-h-[52px] flex items-center justify-center gap-2 rounded-2xl bg-brand-500 text-white font-bold shadow-lg shadow-brand-500/30 active:scale-[0.98] transition"
            >
              <Plus size={18} /> Agregar {rubro.item}
            </button>
          </div>
        </div>
      </BusinessGate>

      {bid && editing && (
        <ProductSheet
          key={editing === 'new' ? 'new' : editing.id}
          businessId={bid}
          product={editing === 'new' ? null : editing}
          categories={categories}
          rubro={rubro}
          nextSort={(products.at(-1)?.sort_order ?? 0) + 10}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); invalidate(); }}
          onDelete={(p) => { setEditing(null); setToDelete(p); }}
        />
      )}

      <ConfirmSheet
        open={!!toDelete}
        title={`¿Borrar “${toDelete?.name ?? ''}”?`}
        confirmLabel="Borrar"
        danger
        busy={remove.isPending}
        onCancel={() => setToDelete(null)}
        onConfirm={() => { if (toDelete) remove.mutate(toDelete); }}
      >
        <p>Deja de aparecer en tu página.</p>
        <p className="text-muted">Si solo se te acabó, mejor marcalo como agotado: así no tenés que cargarlo de nuevo.</p>
      </ConfirmSheet>
    </div>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className="min-w-[52px] min-h-[44px] flex items-center justify-center shrink-0"
    >
      <span className={`w-11 h-6 rounded-full p-0.5 transition-colors ${checked ? 'bg-green-500' : 'bg-line-strong'}`}>
        <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  );
}

// ------------------------------------------------------------
// Alta / edición
// ------------------------------------------------------------

function ProductSheet({
  businessId,
  product,
  categories,
  rubro,
  nextSort,
  onClose,
  onSaved,
  onDelete,
}: {
  businessId: string;
  product: Product | null;
  categories: string[];
  rubro: Rubro;
  nextSort: number;
  onClose: () => void;
  onSaved: () => void;
  onDelete: (p: Product) => void;
}) {
  const [name, setName] = useState(product?.name ?? '');
  // El precio se muestra con formato argentino ("1.500,50") para que lo que
  // edita el dueño se parezca a lo que escribe a mano.
  const [price, setPrice] = useState(product ? Number(product.price).toLocaleString('es-AR') : '');
  const [description, setDescription] = useState(product?.description ?? '');
  const [category, setCategory] = useState(product?.category ?? '');
  const [imageUrl, setImageUrl] = useState<string | null>(product?.image_url ?? null);
  const [preview, setPreview] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [formError, setFormError] = useState('');
  const [camara, setCamara] = useState(false);

  const parsed = parseMoney(price);
  const suggestions = Array.from(new Set([...categories, ...rubro.sugerencias]))
    .filter((c) => c.toLowerCase() !== category.trim().toLowerCase())
    .slice(0, 8);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setFormError('');
    try {
      const out = await prepareImage(file, { maxSide: 1200, aspect: 1 });
      setBlob(out);
      if (preview) URL.revokeObjectURL(preview);
      setPreview(URL.createObjectURL(out));
    } catch (e) {
      setFormError(errMsg(e, 'No se pudo usar esa foto'));
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      const n = name.trim();
      const d = description.trim();
      const c = category.trim();
      if (!n) throw new Error('Ponele un nombre');
      if (n.length > 80) throw new Error('El nombre puede tener hasta 80 letras');
      if (parsed === null || parsed <= 0) throw new Error('Poné un precio válido, por ejemplo 1.500');
      if (parsed >= 10_000_000) throw new Error('El precio es demasiado alto');
      if (d.length > 500) throw new Error('La descripción puede tener hasta 500 letras');
      if (c.length > 40) throw new Error('La categoría puede tener hasta 40 letras');
      const mod = moderateAll(n, d, c);
      if (!mod.ok) throw new Error(mod.reason);

      let url = imageUrl;
      if (blob) url = await uploadBusinessMedia(businessId, blob, 'producto');

      const row = {
        name: n,
        price: Math.round(parsed * 100) / 100,
        description: d || null,
        category: c || null,
        image_url: url,
      };
      if (product) {
        const { error } = await supabase.from('products').update(row).eq('id', product.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('products').insert({ ...row, business_id: businessId, sort_order: nextSort });
        if (error) throw error;
      }
    },
    onMutate: () => setFormError(''),
    onSuccess: () => { void exito(); onSaved(); },
    onError: (e) => { void hapticError(); setFormError(errMsg(e, 'No se pudo guardar')); },
  });

  const shownImage = preview ?? imageUrl;

  return (
    <BottomSheet
      open
      onClose={save.isPending ? () => {} : onClose}
      title={product ? `Editar ${rubro.item}` : `${rubro.itemFem ? 'Nueva' : 'Nuevo'} ${rubro.item}`}
      footer={
        <button
          type="button"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          className="w-full min-h-[52px] rounded-2xl bg-brand-500 text-white font-bold active:scale-[0.98] transition disabled:opacity-60"
        >
          {save.isPending ? 'Guardando…' : product ? 'Guardar cambios' : 'Agregar al catálogo'}
        </button>
      }
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {formError && (
          <Banner tone="error">
            {formError}
            {/30 productos|Starter/i.test(formError) && (
              <Link href="/negocio/plan/" className="block mt-1 font-semibold underline">Ver planes</Link>
            )}
          </Banner>
        )}

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCamara(true)}
            className="w-24 h-24 rounded-2xl bg-subtle border border-dashed border-line-strong flex items-center justify-center overflow-hidden shrink-0"
            aria-label={shownImage ? 'Cambiar foto' : 'Agregar foto'}
          >
            {shownImage
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={shownImage} alt="" className="w-full h-full object-cover" />
              : <Camera className="text-faint" size={24} />}
          </button>
          <div className="text-xs text-muted">
            <p className="font-semibold text-ink-soft text-sm">Foto</p>
            <p>Cuadrada, con buena luz. Con foto se elige mucho más.</p>
            {shownImage && (
              <button type="button" onClick={() => { setBlob(null); setPreview(null); setImageUrl(null); }} className="min-h-[44px] text-red-500 font-semibold">
                Quitar foto
              </button>
            )}
          </div>
          <CamaraCaptura
            open={camara}
            onClose={() => setCamara(false)}
            onCapture={(file) => { void pick(file); }}
            title={`Foto ${rubro.itemFem ? 'de la' : 'del'} ${rubro.item}`}
          />
        </div>

        <Field label="Nombre">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={rubro.ejemploItem} className={INPUT} />
        </Field>

        <Field label="Precio" hint={parsed && parsed > 0 ? `Se muestra como ${formatMoney(parsed)}` : 'Escribilo como siempre: 1.500 o 1500,50'}>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted font-semibold">$</span>
            <input
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              inputMode="decimal"
              placeholder="0"
              className={`${INPUT} pl-8 font-semibold`}
            />
          </div>
        </Field>

        <Field label="Categoría" hint={`Agrupa ${rubro.elCatalogo} en tu página.`}>
          <input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={40} placeholder={`Ej: ${rubro.sugerencias[0]}`} className={INPUT} />
          {suggestions.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pt-2 -mx-1 px-1">
              {suggestions.map((s) => (
                <button key={s} type="button" onClick={() => { void tap(); setCategory(s); }}
                  className="shrink-0 min-h-[36px] px-3 rounded-full border border-line-strong text-xs font-medium text-ink-soft bg-surface active:bg-subtle">
                  {s}
                </button>
              ))}
            </div>
          )}
        </Field>

        <Field label="Descripción (opcional)" hint={`${description.length}/500`}>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} rows={3}
            placeholder="Qué incluye, tamaño, duración…" className={`${INPUT} resize-none`} />
        </Field>

        {product && (
          <button type="button" onClick={() => onDelete(product)}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 text-sm font-semibold text-red-500">
            <Trash2 size={16} /> Borrar {rubro.item}
          </button>
        )}
        {!product && (
          <p className="text-xs text-faint flex items-center gap-1.5"><Pencil size={12} /> Podés editarlo cuando quieras tocándolo en la lista.</p>
        )}
      </form>
    </BottomSheet>
  );
}

const INPUT = 'w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-brand-400';

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm font-semibold text-ink-soft mb-1.5">{label}</span>
      {children}
      {hint && <span className="block text-xs text-faint mt-1">{hint}</span>}
    </label>
  );
}
