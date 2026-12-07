'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import Link from 'next/link';
import { CalendarDays, Camera, Copy, Download, LogOut, MapPin, MessageSquareReply, Share2, ShoppingBag, Star, Store } from 'lucide-react';
import { MapaUbicacion, type Pin } from '@/components/negocio/MapaUbicacion';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useMyBusiness, MY_BUSINESS_KEY } from '@/lib/business';
import { moderateContent } from '@/lib/moderation';
import { withBase } from '@/lib/navigation';
import { exito, error as hapticError, tap } from '@/lib/haptics';
import { parseMoney } from '@/lib/money';
import type { BusinessPedidosCols } from '@/lib/negocioPedidos';
import type { BusinessPlusCols } from '@/lib/negocioPlus';
import type { Business } from '@/types/database';
import { rubroDe } from '@/lib/rubro';
import { Banner, BusinessGate, PageHeader, errMsg, prepareImage, uploadBusinessMedia } from '@/components/business/kit';
import { CamaraCaptura } from '@/components/media/CamaraCaptura';

/**
 * Ajustes del negocio: respuesta automática, logo, el link para compartir y
 * qué recibe por Pintó (pedidos para retirar, reservas o turnos según el
 * rubro, 028 y lib/rubro.ts) y el
 * beneficio para clientes Pintó Plus (030).
 *
 * Son las tres cosas que el comercio tenía resueltas en WhatsApp Business
 * e Instagram (mensaje de bienvenida, foto de perfil, link en la bio). Si no
 * las encuentra acá, no se muda.
 */

// Columnas de 025 y 028 que todavía no están en el tipo Business.
type BusinessWithSettings = Business & BusinessPedidosCols & BusinessPlusCols & { auto_reply?: string | null; auto_reply_enabled?: boolean };

const MAX_REPLY = 300;

const EJEMPLOS = [
  '¡Hola! Gracias por escribirnos 🙌 Te respondemos en un ratito.',
  '¡Hola! Atendemos de lunes a sábado de 8 a 20. Los precios y las promos están en nuestra página de Pintó.',
  '¡Gracias por tu mensaje! Ahora estamos con mucha gente, en cuanto podamos te contestamos 😊',
];

/**
 * Dirección pública de la web.
 *
 * Se prefiere NEXT_PUBLIC_SITE_URL: dentro de la app instalada el origen
 * puede ser el del WebView (capacitor://localhost) y ese link no le sirve a
 * nadie. Si no está configurada se usa el origen actual, que en la PWA es
 * el dominio real.
 */
function siteOrigin(): string {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '');
  try {
    if (raw && /^https?:/.test(raw) && !/[<>{}\s]/.test(raw)) {
      const u = new URL(raw);
      if (u.hostname.includes('.')) return u.origin;
    }
  } catch { /* valor de ejemplo: se ignora */ }
  return typeof window !== 'undefined' ? window.location.origin : '';
}

export default function AjustesPage() {
  const { business: raw, isLoading, error, refetch, isFetching } = useMyBusiness();
  const business = raw as BusinessWithSettings | null;

  return (
    <div className="max-w-lg mx-auto pb-[calc(5rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader title="Ajustes del negocio" subtitle={business?.name} />
      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
      >
        {business && (
          <div className="px-4 space-y-4">
            <LogoCard business={business} />
            <UbicacionCard business={business} />
            <PedidosReservasCard business={business} />
            <BeneficioPlusCard business={business} />
            <AutoReplyCard business={business} />
            <ShareCard business={business} />
            <CuentaCard />
          </div>
        )}
      </BusinessGate>
    </div>
  );
}

// ------------------------------------------------------------
// Ubicación: antes solo se marcaba al crear el negocio y no había forma de
// corregirla. Es lo que usa el mapa de "Cerca" y la ficha del local.
// ------------------------------------------------------------

function UbicacionCard({ business }: { business: BusinessWithSettings }) {
  const queryClient = useQueryClient();
  const guardado: Pin | null = business.latitude != null && business.longitude != null
    ? { lat: Number(business.latitude), lng: Number(business.longitude) } : null;
  const [pin, setPin] = useState<Pin | null>(guardado);
  const [address, setAddress] = useState(business.address ?? '');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const dirty = (pin?.lat ?? null) !== (guardado?.lat ?? null)
    || (pin?.lng ?? null) !== (guardado?.lng ?? null)
    || address.trim() !== (business.address ?? '');

  const save = useMutation({
    mutationFn: async () => {
      const a = address.trim();
      if (a.length > 200) throw new Error('La dirección es muy larga (máximo 200 caracteres)');
      const mod = moderateContent(a);
      if (!mod.ok) throw new Error(mod.reason);
      const { error } = await supabase.from('businesses')
        .update({ latitude: pin?.lat ?? null, longitude: pin?.lng ?? null, address: a || null })
        .eq('id', business.id);
      if (error) throw error;
    },
    onMutate: () => setMsg(null),
    onSuccess: () => {
      void exito();
      setMsg({ tone: 'ok', text: 'Listo: tu local ya aparece ahí en el mapa' });
      void queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });
    },
    onError: (e) => {
      void hapticError();
      setMsg({ tone: 'error', text: errMsg(e, 'No se pudo guardar la ubicación') });
    },
  });

  return (
    <section id="ubicacion" className="rounded-3xl border border-line bg-surface p-4 shadow-sm scroll-mt-20">
      <div className="flex items-center gap-2">
        <MapPin size={18} className="text-brand-500" aria-hidden />
        <h2 className="font-display font-bold text-ink">Ubicación</h2>
      </div>
      <p className="mt-1 text-xs text-muted">
        {guardado ? 'Así te encuentran en el mapa y en "Cerca". Si está mal, marcala de nuevo.' : 'Todavía no marcaste dónde está tu local: sin esto no aparecés en el mapa ni en "Cerca".'}
      </p>
      <div className="mt-3">
        <MapaUbicacion initialPin={guardado} onChange={(p, a) => { setPin(p); setAddress(a); setMsg(null); }} />
      </div>
      <label className="mt-3 block text-xs font-medium text-ink-soft" htmlFor="direccion">Dirección (la ven los clientes)</label>
      <input id="direccion" value={address} maxLength={200} onChange={(e) => { setAddress(e.target.value); setMsg(null); }}
        placeholder="Rivadavia 500, Centro"
        className="mt-1 w-full min-h-[44px] rounded-xl border border-line-strong bg-surface px-3 text-sm text-ink" />
      {dirty && (
        <button type="button" onClick={() => save.mutate()} disabled={save.isPending}
          className="mt-3 w-full min-h-[44px] rounded-xl bg-brand-500 text-white text-sm font-semibold disabled:opacity-60">
          {save.isPending ? 'Guardando…' : 'Guardar ubicación'}
        </button>
      )}
      {msg && <div className="mt-3"><Banner tone={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Banner></div>}
    </section>
  );
}

// ------------------------------------------------------------
// Cuenta: la barra del negocio no tiene "Perfil", así que cerrar sesión
// tiene que estar acá también.
// ------------------------------------------------------------

function CuentaCard() {
  const { user, signOut } = useAuth();
  const router = useRouter();
  const [saliendo, setSaliendo] = useState(false);
  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm">
      <h2 className="font-display font-bold text-ink">Tu cuenta</h2>
      {user?.email && <p className="mt-1 text-xs text-muted">Entraste como {user.email}</p>}
      <button type="button" disabled={saliendo}
        onClick={async () => { setSaliendo(true); try { await signOut(); router.replace('/'); } finally { setSaliendo(false); } }}
        className="mt-3 w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-line-strong text-sm font-semibold text-ink-soft disabled:opacity-60">
        <LogOut size={16} aria-hidden /> {saliendo ? 'Cerrando sesión…' : 'Cerrar sesión'}
      </button>
      <Link href="/perfil/eliminar" className="mt-2 flex min-h-[44px] items-center justify-center text-xs text-faint underline">
        Eliminar mi cuenta
      </Link>
    </section>
  );
}

// ------------------------------------------------------------
// Logo
// ------------------------------------------------------------

function LogoCard({ business }: { business: BusinessWithSettings }) {
  const queryClient = useQueryClient();
  const [camara, setCamara] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      // Cuadrado y chico: se muestra a 40-96 px en toda la app.
      const blob = await prepareImage(file, { maxSide: 512, aspect: 1, quality: 0.9 });
      setPreview(URL.createObjectURL(blob));
      const url = await uploadBusinessMedia(business.id, blob, 'logo');
      const { error } = await supabase.from('businesses').update({ logo_url: url }).eq('id', business.id);
      if (error) throw error;
    },
    onMutate: () => setMsg(null),
    onSuccess: () => {
      void exito();
      setMsg({ tone: 'ok', text: 'Logo actualizado' });
      void queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });
    },
    onError: (e) => {
      void hapticError();
      setPreview(null);
      setMsg({ tone: 'error', text: errMsg(e, 'No se pudo subir el logo') });
    },
  });

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const src = preview ?? business.logo_url;

  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm">
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => setCamara(true)}
          disabled={upload.isPending}
          aria-label="Cambiar logo"
          className="relative w-20 h-20 rounded-full bg-subtle border border-line overflow-hidden shrink-0 flex items-center justify-center"
        >
          {src
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={src} alt="" className={`w-full h-full object-cover ${upload.isPending ? 'opacity-50' : ''}`} />
            : <Store size={28} className="text-faint" />}
          <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-brand-500 text-white flex items-center justify-center border-2 border-surface">
            <Camera size={14} />
          </span>
        </button>
        <div className="min-w-0">
          <h2 className="font-display font-bold text-ink">Logo</h2>
          <p className="text-xs text-muted">Es lo que se ve en tus historias, el chat y el mapa. Mejor cuadrado y con fondo liso.</p>
          <button
            type="button"
            onClick={() => setCamara(true)}
            disabled={upload.isPending}
            className="min-h-[44px] text-sm font-semibold text-brand-600"
          >
            {upload.isPending ? 'Subiendo…' : src ? 'Cambiar logo' : 'Subir logo'}
          </button>
        </div>
      </div>
      <CamaraCaptura
        open={camara}
        onClose={() => setCamara(false)}
        onCapture={(f) => upload.mutate(f)}
        title="Logo del negocio"
      />
      {msg && <div className="mt-3"><Banner tone={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Banner></div>}
    </section>
  );
}

// ------------------------------------------------------------
// Pedidos y reservas
// ------------------------------------------------------------

/**
 * Qué puede pedirle la gente al negocio por Pintó, y su ticket promedio.
 *
 * Los interruptores se guardan en el acto (como la respuesta automática al
 * apagarla): es lo que el dueño espera de un interruptor. El ticket va con
 * su botón porque se escribe.
 *
 * El ticket promedio no se muestra a nadie: sirve para estimar cuánta plata
 * le dejaron los clientes que trajo Pintó en /negocio/resultados.
 */
function PedidosReservasCard({ business }: { business: BusinessWithSettings }) {
  const queryClient = useQueryClient();
  // Sin 028 las columnas no vienen: se muestran como vienen por defecto.
  const [bookings, setBookings] = useState(business.accepts_bookings ?? true);
  const [pickup, setPickup] = useState(business.accepts_pickup ?? true);
  const ticketGuardado = business.avg_ticket == null ? '' : String(Math.round(Number(business.avg_ticket)));
  const [ticket, setTicket] = useState(ticketGuardado);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);

  // Sin productos disponibles no se puede pedir nada para retirar.
  const productsQ = useQuery({
    queryKey: ['negocio', 'productos_disponibles', business.id],
    queryFn: async () => {
      const { count, error } = await supabase.from('products')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', business.id).eq('is_available', true);
      if (error) throw error;
      return count ?? 0;
    },
    staleTime: 60_000,
  });
  const sinProductos = productsQ.data === 0;

  // El rubro decide las palabras y qué se ofrece; lo habilitado lo dicen
  // las columnas. Un interruptor encendido se muestra siempre, aunque el
  // rubro no lo sugiera, para que se pueda apagar.
  const rubro = rubroDe(business);
  const verReservas = rubro.reserva.ofrecer || bookings;
  const verPickup = rubro.pedido.ofrecer || pickup;

  // Desde Resultados se llega con #pedidos-reservas; la tarjeta se dibuja
  // después de cargar el negocio, así que el salto del navegador no la encuentra.
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash === '#pedidos-reservas') ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const save = useMutation({
    mutationFn: async (patch: { accepts_bookings?: boolean; accepts_pickup?: boolean; avg_ticket?: number | null }) => {
      const { error } = await supabase.from('businesses').update(patch).eq('id', business.id);
      if (error) throw error;
    },
    onMutate: () => setMsg(null),
    onSuccess: (_d, patch) => {
      void exito();
      if ('avg_ticket' in patch) {
        setMsg({ tone: 'ok', text: patch.avg_ticket == null ? 'Sacaste el ticket promedio' : 'Listo: ya podemos estimar lo que te dejan los clientes de Pintó' });
        void queryClient.invalidateQueries({ queryKey: ['business_value_report'] });
      }
      void queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });
    },
    onError: (e, patch) => {
      void hapticError();
      // El interruptor vuelve a como estaba si no se pudo guardar.
      if ('accepts_bookings' in patch) setBookings(business.accepts_bookings ?? true);
      if ('accepts_pickup' in patch) setPickup(business.accepts_pickup ?? true);
      setMsg({ tone: 'error', text: errMsg(e, 'No se pudo guardar') });
    },
  });

  const guardarTicket = () => {
    const t = ticket.trim();
    if (!t) { save.mutate({ avg_ticket: null }); return; }
    const v = parseMoney(t);
    if (v == null || v < 0) { setMsg({ tone: 'error', text: 'Escribí un número, por ejemplo 8000' }); return; }
    if (v > 10_000_000) { setMsg({ tone: 'error', text: 'Ese número es demasiado grande' }); return; }
    save.mutate({ avg_ticket: Math.round(v) });
  };

  const ticketDirty = ticket.trim() !== ticketGuardado;

  return (
    <section ref={ref} id="pedidos-reservas" className="rounded-3xl border border-line bg-surface p-4 shadow-sm scroll-mt-20">
      <h2 className="font-display font-bold text-ink">Pedidos y reservas</h2>
      <p className="text-xs text-muted">
        Lo que la gente te puede pedir desde tu página de Pintó. No se cobra por la app: pagan en el local.
      </p>

      <div className="mt-3 divide-y divide-line">
        {verReservas && (
          <Interruptor
            Icon={CalendarDays}
            titulo={rubro.reserva.ajustesTitulo}
            texto={rubro.reserva.ajustesTexto}
            on={bookings}
            onChange={(v) => { setBookings(v); save.mutate({ accepts_bookings: v }); }}
          />
        )}
        {verPickup && (
          <Interruptor
            Icon={ShoppingBag}
            titulo={rubro.pedido.ajustesTitulo}
            texto={rubro.pedido.ajustesTexto}
            on={pickup}
            onChange={(v) => { setPickup(v); save.mutate({ accepts_pickup: v }); }}
          />
        )}
      </div>
      {!verReservas && (
        <p className="mt-2 text-xs text-muted">
          En tu página, el botón «{rubro.mensaje}» abre el chat: ahí te preguntan por stock, talles o horarios.
        </p>
      )}
      {pickup && sinProductos && (
        <div className="mt-2">
          <Banner tone="warn">
            Para recibir pedidos necesitás cargar algo en tu{' '}
            <Link href="/negocio/catalogo/" className="underline font-semibold">catálogo</Link>.
          </Banner>
        </div>
      )}

      <div className="mt-4 pt-4 border-t border-line">
        <label htmlFor="avg-ticket" className="block text-sm font-semibold text-ink">Ticket promedio por persona ($)</label>
        <p className="text-xs text-muted">
          Más o menos cuánto gasta cada persona cuando viene. Con esto calculamos cuánta plata te dejaron los clientes que trajo Pintó. No lo ve nadie más.
        </p>
        <div className="mt-2 flex gap-2">
          <input
            id="avg-ticket"
            type="text"
            inputMode="numeric"
            value={ticket}
            onChange={(e) => setTicket(e.target.value)}
            placeholder="Por ejemplo, 8000"
            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-brand-400"
          />
          <button
            type="button"
            onClick={guardarTicket}
            disabled={!ticketDirty || save.isPending}
            className="min-h-[48px] px-5 rounded-xl bg-brand-500 text-white font-bold disabled:opacity-40 active:scale-[0.98] transition"
          >
            {save.isPending && ticketDirty ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>

      {msg && <div className="mt-3"><Banner tone={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Banner></div>}
    </section>
  );
}

function Interruptor({
  Icon, titulo, texto, on, onChange,
}: { Icon: typeof Store; titulo: string; texto: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center gap-3 py-2.5">
      <span className="w-10 h-10 rounded-xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 flex items-center justify-center shrink-0">
        <Icon size={20} />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-ink">{titulo}</p>
        <p className="text-xs text-muted">{texto}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={titulo}
        onClick={() => { void tap(); onChange(!on); }}
        className="min-w-[52px] min-h-[44px] flex items-center justify-center shrink-0"
      >
        <span className={`w-11 h-6 rounded-full p-0.5 transition-colors ${on ? 'bg-green-500' : 'bg-line-strong'}`}>
          <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : ''}`} />
        </span>
      </button>
    </div>
  );
}

// ------------------------------------------------------------
// Beneficio Plus
// ------------------------------------------------------------

const PERK_MIN = 3;
const PERK_MAX = 80;

/**
 * El beneficio fijo para clientes Pintó Plus (030). Texto y valor van
 * juntos: la base exige los dos o ninguno (businesses_plus_perk_check). El
 * valor no se muestra como precio: sirve para decirle al cliente cuánto
 * ahorró y al negocio cuánto dio.
 *
 * Desde el panel, Resultados y Validar reserva se llega con #beneficio-plus.
 */
function BeneficioPlusCard({ business }: { business: BusinessWithSettings }) {
  const queryClient = useQueryClient();
  const perkGuardado = (business.plus_perk ?? '').trim();
  const valorGuardado = business.plus_perk_value == null ? '' : String(Math.round(Number(business.plus_perk_value)));
  const [perk, setPerk] = useState(perkGuardado);
  const [valor, setValor] = useState(valorGuardado);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [confirmarQuitar, setConfirmarQuitar] = useState(false);

  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash === '#beneficio-plus') ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const save = useMutation({
    mutationFn: async (patch: { plus_perk: string | null; plus_perk_value: number | null }) => {
      const { error } = await supabase.from('businesses').update(patch).eq('id', business.id);
      if (error) throw error;
    },
    onMutate: () => setMsg(null),
    onSuccess: (_d, patch) => {
      void exito();
      setConfirmarQuitar(false);
      if (patch.plus_perk == null) {
        setPerk('');
        setValor('');
        setMsg({ tone: 'ok', text: 'Sacaste tu beneficio Plus' });
      } else {
        setMsg({ tone: 'ok', text: 'Listo: los clientes Plus ya ven tu beneficio' });
      }
      void queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['business_plus_report'] });
    },
    onError: (e) => {
      void hapticError();
      setConfirmarQuitar(false);
      const m = errMsg(e, 'No se pudo guardar');
      setMsg({
        tone: 'error',
        text: /plus_perk_check/.test(m) ? `El beneficio tiene que tener entre ${PERK_MIN} y ${PERK_MAX} letras y un valor mayor a $0` : m,
      });
    },
  });

  const guardar = () => {
    const t = perk.trim();
    if (t.length < PERK_MIN) { setMsg({ tone: 'error', text: `Escribí el beneficio (al menos ${PERK_MIN} letras)` }); return; }
    if (t.length > PERK_MAX) { setMsg({ tone: 'error', text: `Puede tener hasta ${PERK_MAX} letras` }); return; }
    const mod = moderateContent(t);
    if (!mod.ok) { setMsg({ tone: 'error', text: mod.reason ?? 'Revisá el texto' }); return; }
    if (!valor.trim()) { setMsg({ tone: 'error', text: 'Contanos cuánto vale más o menos, por ejemplo 3000' }); return; }
    const v = parseMoney(valor);
    if (v == null || !(v > 0)) { setMsg({ tone: 'error', text: 'El valor tiene que ser un número mayor a $0, por ejemplo 3000' }); return; }
    if (v > 1_000_000) { setMsg({ tone: 'error', text: 'Ese valor es demasiado grande' }); return; }
    save.mutate({ plus_perk: t, plus_perk_value: Math.round(v * 100) / 100 });
  };

  const dirty = perk.trim() !== perkGuardado || valor.trim() !== valorGuardado;
  const tiene = !!perkGuardado;
  const rubro = rubroDe(business);

  return (
    <section ref={ref} id="beneficio-plus" className="rounded-3xl border border-amber-300 dark:border-amber-500/40 bg-surface p-4 shadow-sm scroll-mt-20">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
          <Star size={20} fill="currentColor" />
        </span>
        <div className="flex-1 min-w-0">
          <h2 className="font-display font-bold text-ink">Beneficio Plus</h2>
          <p className="text-xs text-muted">
            Un beneficio fijo para clientes Pintó Plus: los que más salen. Aparece con una etiqueta dorada en tu perfil, {rubro.tuCatalogo} y tus promos.
          </p>
        </div>
      </div>

      {tiene && (
        <p className="mt-3 inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-full bg-amber-400 text-amber-950">
          ⭐ Plus: {perkGuardado}
        </p>
      )}

      <label htmlFor="plus-perk" className="block mt-3 text-sm font-semibold text-ink">¿Qué le das a un cliente Plus?</label>
      <input
        id="plus-perk"
        type="text"
        value={perk}
        onChange={(e) => setPerk(e.target.value.slice(0, PERK_MAX))}
        maxLength={PERK_MAX}
        placeholder={`Por ejemplo, ${rubro.perkEjemplos[0]}`}
        className="mt-1 w-full px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-amber-400"
      />
      <p className="text-xs text-faint text-right">{perk.trim().length}/{PERK_MAX}</p>
      <div className="flex flex-wrap gap-1.5">
        {rubro.perkEjemplos.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => { void tap(); setPerk(e); }}
            className="min-h-[36px] px-3 rounded-full bg-subtle text-xs text-ink-soft active:bg-line"
          >
            {e}
          </button>
        ))}
      </div>

      <label htmlFor="plus-perk-value" className="block mt-4 text-sm font-semibold text-ink">¿Cuánto vale más o menos? ($)</label>
      <p className="text-xs text-muted">
        Con esto le mostramos al cliente cuánto ahorró, y a vos cuánto diste. Va junto con el beneficio.
      </p>
      <input
        id="plus-perk-value"
        type="text"
        inputMode="numeric"
        value={valor}
        onChange={(e) => setValor(e.target.value)}
        placeholder="Por ejemplo, 3000"
        className="mt-2 w-full px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-amber-400"
      />

      {msg && <div className="mt-3"><Banner tone={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Banner></div>}

      <button
        type="button"
        onClick={guardar}
        disabled={!dirty || save.isPending}
        className="mt-3 w-full min-h-[48px] rounded-2xl bg-amber-400 text-amber-950 font-bold disabled:opacity-40 active:scale-[0.98] transition"
      >
        {save.isPending && !confirmarQuitar ? 'Guardando…' : tiene ? 'Guardar cambios' : 'Ofrecer beneficio Plus'}
      </button>

      {tiene && (
        confirmarQuitar ? (
          <div className="mt-2 rounded-2xl border border-line p-3">
            <p className="text-sm text-ink-soft">¿Sacar tu beneficio Plus? Los clientes Plus dejan de verlo en tu perfil.</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setConfirmarQuitar(false)} disabled={save.isPending}
                className="min-h-[44px] rounded-xl border border-line-strong text-sm font-semibold text-ink-soft disabled:opacity-50">
                Cancelar
              </button>
              <button type="button" onClick={() => save.mutate({ plus_perk: null, plus_perk_value: null })} disabled={save.isPending}
                className="min-h-[44px] rounded-xl bg-red-600 text-white text-sm font-bold disabled:opacity-50">
                {save.isPending ? 'Sacando…' : 'Sí, sacarlo'}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => { void tap(); setConfirmarQuitar(true); }}
            className="mt-1 w-full min-h-[44px] text-sm font-semibold text-muted"
          >
            Sacar beneficio Plus
          </button>
        )
      )}
    </section>
  );
}

// ------------------------------------------------------------
// Respuesta automática
// ------------------------------------------------------------

function AutoReplyCard({ business }: { business: BusinessWithSettings }) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(!!business.auto_reply_enabled);
  const [text, setText] = useState(business.auto_reply ?? '');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const dirty = enabled !== !!business.auto_reply_enabled || text.trim() !== (business.auto_reply ?? '').trim();

  const save = useMutation({
    mutationFn: async (next: { enabled: boolean; text: string }) => {
      const t = next.text.trim();
      if (next.enabled && !t) throw new Error('Escribí el mensaje antes de activarla');
      if (t.length > MAX_REPLY) throw new Error(`Puede tener hasta ${MAX_REPLY} letras`);
      const mod = moderateContent(t);
      if (!mod.ok) throw new Error(mod.reason);
      const { error } = await supabase.from('businesses')
        .update({ auto_reply: t || null, auto_reply_enabled: next.enabled })
        .eq('id', business.id);
      if (error) throw error;
    },
    onMutate: () => setMsg(null),
    onSuccess: (_d, next) => {
      void exito();
      setMsg({ tone: 'ok', text: next.enabled ? 'Listo: la respuesta automática está activa' : 'Respuesta automática apagada' });
      void queryClient.invalidateQueries({ queryKey: MY_BUSINESS_KEY });
    },
    onError: (e, next) => {
      void hapticError();
      // El interruptor vuelve a como estaba si no se pudo guardar.
      if (next.enabled !== !!business.auto_reply_enabled) setEnabled(!!business.auto_reply_enabled);
      setMsg({ tone: 'error', text: errMsg(e, 'No se pudo guardar') });
    },
  });

  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-accent-50 dark:bg-accent-500/15 text-accent-600 flex items-center justify-center shrink-0">
          <MessageSquareReply size={20} />
        </span>
        <div className="flex-1 min-w-0">
          <h2 className="font-display font-bold text-ink">Respuesta automática</h2>
          <p className="text-xs text-muted">
            Contesta sola al primer mensaje de cada cliente (una vez cada 12 h), como el saludo de WhatsApp Business.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Activar respuesta automática"
          onClick={() => {
            void tap();
            const next = !enabled;
            setEnabled(next);
            // Apagarla se guarda en el acto; prenderla espera a que haya texto.
            if (!next || text.trim()) save.mutate({ enabled: next, text });
          }}
          className="min-w-[52px] min-h-[44px] flex items-center justify-center shrink-0"
        >
          <span className={`w-11 h-6 rounded-full p-0.5 transition-colors ${enabled ? 'bg-green-500' : 'bg-line-strong'}`}>
            <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-5' : ''}`} />
          </span>
        </button>
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={MAX_REPLY}
        rows={3}
        placeholder="¡Hola! Gracias por escribirnos, ya te respondemos."
        className="mt-3 w-full px-3.5 py-2.5 rounded-xl border border-line-strong bg-surface text-ink text-[16px] outline-none focus:border-brand-400 resize-none"
      />
      <p className="text-xs text-faint text-right">{text.length}/{MAX_REPLY}</p>

      <p className="text-xs font-semibold text-muted mt-1 mb-1.5">Ideas para arrancar</p>
      <div className="space-y-1.5">
        {EJEMPLOS.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => { void tap(); setText(e); }}
            className="w-full text-left min-h-[44px] px-3 py-2 rounded-xl bg-subtle text-xs text-ink-soft active:bg-line"
          >
            {e}
          </button>
        ))}
      </div>

      {msg && <div className="mt-3"><Banner tone={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Banner></div>}

      <button
        type="button"
        onClick={() => save.mutate({ enabled, text })}
        disabled={!dirty || save.isPending}
        className="mt-3 w-full min-h-[48px] rounded-2xl bg-brand-500 text-white font-bold disabled:opacity-40 active:scale-[0.98] transition"
      >
        {save.isPending ? 'Guardando…' : 'Guardar'}
      </button>
    </section>
  );
}

// ------------------------------------------------------------
// Link y QR
// ------------------------------------------------------------

function ShareCard({ business }: { business: BusinessWithSettings }) {
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState('');

  // El origen se resuelve en el cliente: en el export estático no hay window.
  useEffect(() => { setOrigin(siteOrigin()); }, []);

  const url = useMemo(() => (origin ? `${origin}${withBase(`/local/?id=${business.id}`)}` : ''), [origin, business.id]);

  // Grande (1024 px) para que impreso en A5 siga siendo nítido y se lea
  // desde lejos en el mostrador. Corrección de errores 'Q': aguanta una
  // esquina manchada o un reflejo del plástico.
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    QRCode.toDataURL(url, { width: 1024, margin: 2, errorCorrectionLevel: 'Q', color: { dark: '#1A1A2E', light: '#FFFFFF' } })
      .then((d) => { if (!cancelled) setQr(d); })
      .catch(() => { if (!cancelled) setQr(null); });
    return () => { cancelled = true; };
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      void exito();
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Sin permiso de portapapeles (WebView viejo): que lo copie a mano.
      window.prompt('Copiá el link:', url);
    }
  };

  const share = async () => {
    void tap();
    const text = `Mirá ${rubroDe(business).elCatalogo} y las promos de ${business.name} en Pintó 👇`;
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title: business.name, text, url }); return; }
      catch (e) { if ((e as Error)?.name === 'AbortError') return; }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`, '_blank');
  };

  const download = () => {
    if (!qr) return;
    void tap();
    const a = document.createElement('a');
    a.href = qr;
    a.download = `qr-${business.slug || 'mi-negocio'}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm">
      <h2 className="font-display font-bold text-ink">Tu página en Pintó</h2>
      <p className="text-xs text-muted">Ponelo en la bio de Instagram, en tu estado de WhatsApp y en el mostrador.</p>

      <div className="mt-3 flex items-center gap-2 rounded-xl bg-subtle px-3 py-2.5">
        <p className="flex-1 min-w-0 text-xs text-ink-soft truncate font-mono">{url || 'Cargando…'}</p>
      </div>

      <div className="grid grid-cols-2 gap-2 mt-2">
        <button type="button" onClick={() => { void copy(); }} disabled={!url}
          className="min-h-[48px] rounded-xl border border-line-strong flex items-center justify-center gap-2 text-sm font-semibold text-ink-soft disabled:opacity-50">
          <Copy size={16} /> {copied ? '¡Copiado!' : 'Copiar'}
        </button>
        <button type="button" onClick={() => { void share(); }} disabled={!url}
          className="min-h-[48px] rounded-xl bg-brand-500 text-white flex items-center justify-center gap-2 text-sm font-bold disabled:opacity-50">
          <Share2 size={16} /> Compartir
        </button>
      </div>

      <div className="mt-5 rounded-2xl border border-line p-4 text-center">
        <p className="text-sm font-semibold text-ink">QR para el mostrador</p>
        <p className="text-xs text-muted">El cliente lo escanea y ve {rubroDe(business).tuCatalogo}, tus promos y cómo escribirte.</p>
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt={`Código QR de ${business.name}`} className="mx-auto mt-3 w-52 h-52 rounded-xl bg-white p-1" />
        ) : (
          <div className="mx-auto mt-3 w-52 h-52 skeleton rounded-xl" aria-busy="true" />
        )}
        <button
          type="button"
          onClick={download}
          disabled={!qr}
          className="mt-3 w-full min-h-[48px] rounded-xl bg-ink text-canvas flex items-center justify-center gap-2 text-sm font-bold disabled:opacity-50"
        >
          <Download size={16} /> Descargar QR para imprimir
        </button>
      </div>
    </section>
  );
}
