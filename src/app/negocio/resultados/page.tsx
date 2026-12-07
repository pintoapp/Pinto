'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown, ArrowUp, CalendarCheck, Eye, Heart, Lightbulb, MapPin, MessageCircle, PlaySquare,
  ShoppingBag, Star, Tag, Ticket, UserX,
} from 'lucide-react';
import { useMyBusiness } from '@/lib/business';
import { rubroDe, type Rubro } from '@/lib/rubro';
import { tap } from '@/lib/haptics';
import { periodos, plataRedonda, useValueReport, type PeriodoId, type ValueReport } from '@/lib/negocioPedidos';
import { perkDe, usePlusReport, type BusinessPlusCols, type PlusReport } from '@/lib/negocioPlus';
import { Banner, BusinessGate, PageHeader } from '@/components/business/kit';

/**
 * "Lo que Pintó te trajo".
 *
 * El negocio paga una mensualidad para aparecer. Si no ve qué le da a
 * cambio, la corta al tercer mes. Esta pantalla responde esa pregunta con
 * los números de business_value_report() (028): gente que vino (pedidos
 * retirados, reservas que vinieron, canjes de promos, check-ins), cuántos
 * eran nuevos, y lo que eso vale frente a lo que paga.
 *
 * Tiene que sentirse como una buena noticia, pero honesta: todo lo que se
 * muestra sale de la base. La plata solo se estima si el negocio cargó su
 * ticket promedio, y se dice que es aproximada.
 */

export default function ResultadosPage() {
  const { business, isLoading, error, refetch, isFetching } = useMyBusiness();
  const bid = business?.id;
  // Una vez por visita: si se recalculaba en cada render, "ahora" cambiaba
  // y con él la clave de la consulta.
  const lista = useMemo(() => periodos(), []);
  const [pid, setPid] = useState<PeriodoId>('mes');
  const periodo = lista.find((p) => p.id === pid) ?? lista[0];

  const actualQ = useValueReport(bid, periodo.actual);
  const anteriorQ = useValueReport(bid, periodo.anterior);
  const r = actualQ.data;
  // Clientes Plus (030), mismo período.
  const plusQ = usePlusReport(bid, periodo.actual);
  const perk = perkDe(business as (typeof business & BusinessPlusCols) | null);

  return (
    <div className="max-w-lg mx-auto pb-[calc(5rem+env(safe-area-inset-bottom,0px))]">
      <PageHeader title="Lo que Pintó te trajo" subtitle={business?.name} />

      <BusinessGate
        isLoading={isLoading}
        error={error}
        hasBusiness={!!business}
        onRetry={() => { void refetch(); }}
        isRetrying={isFetching}
      >
        <div className="px-4 space-y-4">
          <div role="tablist" aria-label="Período" className="flex gap-1.5 overflow-x-auto -mx-4 px-4 pb-1">
            {lista.map((p) => {
              const on = p.id === pid;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => { void tap(); setPid(p.id); }}
                  className={`shrink-0 min-h-[40px] px-3.5 rounded-full text-sm font-semibold transition ${
                    on ? 'bg-ink text-canvas' : 'bg-surface border border-line text-muted'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {actualQ.isLoading ? (
            <div className="space-y-3" aria-busy="true">
              <div className="skeleton h-48 rounded-3xl" />
              <div className="grid grid-cols-2 gap-2"><div className="skeleton h-24 rounded-2xl" /><div className="skeleton h-24 rounded-2xl" /></div>
            </div>
          ) : actualQ.error || !r ? (
            <Banner tone="error" title="No pudimos traer tus resultados">
              <button onClick={() => { void actualQ.refetch(); }} className="underline font-semibold min-h-[44px]">Reintentar</button>
            </Banner>
          ) : (
            <>
              <Hero r={r} frase={periodo.frase} anterior={anteriorQ.data} contra={periodo.contra} />

              {r.people > 0 && <BloqueValor r={r} mensual={periodo.mensual} />}

              {r.people === 0 && <ComoTraerGente rubro={rubroDe(business)} />}

              <Desglose r={r} />

              <ComoTeEncuentran r={r} />

              <ClientesPlus loading={plusQ.isLoading} report={plusQ.data} failed={!!plusQ.error} perk={perk?.perk ?? null} />

              {r.avg_ticket == null && <InvitarTicket />}

              <p className="text-xs text-faint text-center px-6">
                Cuentan las personas que retiraron un pedido, vinieron a una reserva o un turno, canjearon una promo o hicieron
                check-in con Pintó. Cada persona suma una vez por período.
              </p>
            </>
          )}
        </div>
      </BusinessGate>
    </div>
  );
}

// ------------------------------------------------------------
// Hero
// ------------------------------------------------------------

function Hero({ r, frase, anterior, contra }: { r: ValueReport; frase: string; anterior?: ValueReport; contra: string }) {
  const n = useCountUp(r.people);
  const vacio = r.people === 0;

  return (
    <section className={`relative overflow-hidden rounded-3xl p-5 shadow-lg ${
      vacio ? 'bg-surface border border-line' : 'bg-gradient-to-br from-brand-500 to-accent-500 text-white'
    }`}>
      {!vacio && <span className="absolute -right-6 -top-6 text-[7rem] opacity-15 select-none" aria-hidden>🎉</span>}
      <p className={`text-xs font-bold uppercase tracking-wide ${vacio ? 'text-faint' : 'opacity-80'}`}>
        {frase.charAt(0).toUpperCase() + frase.slice(1)}
      </p>
      <p className="font-display font-black text-6xl leading-none mt-2 tabular-nums" aria-live="polite">{n}</p>
      <p className={`font-display font-bold text-lg mt-1 ${vacio ? 'text-ink' : ''}`}>
        {r.people === 1 ? 'persona vino por Pintó' : 'personas vinieron por Pintó'}
      </p>
      {!vacio && (
        <p className="text-sm opacity-90 mt-1">
          {r.new_people} {r.new_people === 1 ? 'nueva' : 'nuevas'} · {r.returning_people} {r.returning_people === 1 ? 'volvió' : 'volvieron'}
        </p>
      )}
      {vacio && (
        <p className="text-sm text-muted mt-1">
          Todavía no hay visitas registradas en este período. Abajo te dejamos lo que más gente trae.
        </p>
      )}
      {anterior && <Comparacion actual={r.people} anterior={anterior.people} contra={contra} claro={vacio} />}
    </section>
  );
}

function Comparacion({ actual, anterior, contra, claro }: { actual: number; anterior: number; contra: string; claro: boolean }) {
  if (actual === 0 && anterior === 0) return null;
  const base = claro ? 'bg-subtle text-ink-soft' : 'bg-white/20';
  if (anterior === 0) {
    return <p className={`inline-flex items-center gap-1 mt-3 text-xs font-semibold px-2.5 py-1 rounded-full ${base}`}><ArrowUp size={12} /> Pasaste de 0 a {actual}</p>;
  }
  const pct = Math.round(((actual - anterior) / anterior) * 100);
  if (pct === 0) {
    return <p className={`inline-flex mt-3 text-xs font-semibold px-2.5 py-1 rounded-full ${base}`}>Igual {contra} ({anterior})</p>;
  }
  const sube = pct > 0;
  return (
    <p className={`inline-flex items-center gap-1 mt-3 text-xs font-semibold px-2.5 py-1 rounded-full ${base}`}>
      {sube ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
      {Math.abs(pct)}% {sube ? 'más' : 'menos'} {contra} ({anterior})
    </p>
  );
}

/** Cuenta de 0 al número, rápido. Sin animación si el teléfono pide menos movimiento. */
function useCountUp(target: number, ms = 900): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || target <= 0) { setN(target); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      // ease-out: arranca rápido y frena al llegar.
      setN(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return n;
}

// ------------------------------------------------------------
// Lo que vale
// ------------------------------------------------------------

function BloqueValor({ r, mensual }: { r: ValueReport; mensual: boolean }) {
  const precio = r.plan_price ?? 0;
  const est = r.estimated_revenue;
  const veces = est != null && precio > 0 ? est / precio : null;

  // Prueba gratis o plan sin costo: no hay "costo por cliente" que mostrar.
  if (precio <= 0) {
    return (
      <section className="rounded-3xl border border-green-200 dark:border-green-500/30 bg-green-50 dark:bg-green-500/10 p-4">
        <p className="font-display font-bold text-ink">Por ahora no te costó nada</p>
        <p className="text-sm text-ink-soft mt-0.5">
          {r.people} {r.people === 1 ? 'persona' : 'personas'} sin pagar un peso
          {est != null && est > 0 ? <> y te dejaron aprox. <strong className="text-ink">{plataRedonda(est)}</strong></> : null}.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm space-y-3">
      {mensual && r.cost_per_person != null ? (
        <div>
          <p className="text-xs font-bold uppercase text-faint">Cada cliente te costó</p>
          <p className="font-display font-black text-3xl text-ink">{plataRedonda(r.cost_per_person)}</p>
          <p className="text-xs text-muted">
            Tu plan {r.plan_name ?? ''} sale {plataRedonda(precio)} por mes, dividido las {r.people} {r.people === 1 ? 'persona' : 'personas'} que vinieron.
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted">Elegí un mes para ver cuánto te costó cada cliente.</p>
      )}
      {est != null && est > 0 && (
        <div className="rounded-2xl bg-green-50 dark:bg-green-500/10 px-3.5 py-3">
          <p className="text-sm text-ink">
            Te dejaron aprox. <strong className="font-display text-lg">{plataRedonda(est)}</strong>
          </p>
          {mensual && veces != null && veces >= 1 && (
            <p className="text-sm font-bold text-green-700 dark:text-green-300">
              {veces >= 10 ? Math.round(veces) : veces.toFixed(1).replace('.', ',')} veces lo que pagás por Pintó
            </p>
          )}
          <p className="text-[0.7rem] text-muted mt-1">
            Pedidos retirados con su total real{r.avg_ticket != null ? ` + comensales y check-ins × tu ticket promedio (${plataRedonda(r.avg_ticket)})` : ''}.
          </p>
        </div>
      )}
    </section>
  );
}

function InvitarTicket() {
  return (
    <Link
      href="/negocio/ajustes/#pedidos-reservas"
      onClick={() => { void tap(); }}
      className="flex items-start gap-3 rounded-3xl border border-dashed border-brand-300 bg-brand-50/60 dark:bg-brand-500/10 p-4 active:scale-[0.99] transition"
    >
      <span className="text-2xl" aria-hidden>💵</span>
      <span className="flex-1 min-w-0">
        <span className="block font-display font-bold text-ink">¿Cuánta plata te dejó esta gente?</span>
        <span className="block text-sm text-ink-soft mt-0.5">
          Cargá cuánto gasta en promedio cada persona y te calculamos lo que te dejaron los clientes que trajo Pintó.
        </span>
        <span className="block text-sm font-bold text-brand-600 mt-1.5">Cargar ticket promedio ›</span>
      </span>
    </Link>
  );
}

// ------------------------------------------------------------
// Desglose
// ------------------------------------------------------------

function Desglose({ r }: { r: ValueReport }) {
  return (
    <section>
      <h2 className="font-display font-bold text-ink mb-2 px-1">Cómo vinieron</h2>
      <div className="grid grid-cols-2 gap-2">
        <Tarjeta Icon={CalendarCheck} tint="text-sky-600 bg-sky-50 dark:bg-sky-500/15" valor={r.bookings_completed} titulo="Reservas que vinieron"
          detalle={r.booking_guests > 0 ? `${r.booking_guests} comensales` : r.bookings > 0 ? `${r.bookings} pedidas` : undefined} />
        <Tarjeta Icon={ShoppingBag} tint="text-amber-600 bg-amber-50 dark:bg-amber-500/15" valor={r.pickups_completed} titulo="Pedidos retirados"
          detalle={r.pickup_revenue > 0 ? plataRedonda(r.pickup_revenue) : r.pickups > 0 ? `${r.pickups} pedidos` : undefined} />
        <Tarjeta Icon={Ticket} tint="text-rose-600 bg-rose-50 dark:bg-rose-500/15" valor={r.redemptions} titulo="Promos canjeadas"
          detalle={r.promo_reservations > 0 ? `${r.promo_reservations} reservas de promo` : undefined} />
        <Tarjeta Icon={MapPin} tint="text-green-600 bg-green-50 dark:bg-green-500/15" valor={r.checkins} titulo="Check-ins" />
      </div>
      {r.no_shows > 0 && (
        <p className="mt-2 flex items-center gap-2 text-xs text-muted px-1">
          <UserX size={14} /> {r.no_shows} {r.no_shows === 1 ? 'reserva o pedido quedó' : 'reservas o pedidos quedaron'} sin venir. Confirmar por chat el mismo día ayuda.
        </p>
      )}
    </section>
  );
}

function ComoTeEncuentran({ r }: { r: ValueReport }) {
  return (
    <section>
      <h2 className="font-display font-bold text-ink mb-2 px-1">Cómo te encuentran</h2>
      <div className="rounded-3xl border border-line bg-surface shadow-sm divide-y divide-line">
        <Fila Icon={Eye} label="Vieron tu perfil" valor={r.profile_views} />
        <Fila Icon={Tag} label="Vieron tus promos" valor={r.promo_views} />
        <Fila Icon={PlaySquare} label="Vieron tus historias" valor={r.story_views} />
        <Fila Icon={Heart} label="Seguidores nuevos" valor={r.new_followers} extra={`${r.followers} en total`} />
        <Fila Icon={MessageCircle} label="Te escribieron" valor={r.chats} extra={r.chats === 1 ? 'persona' : 'personas'} />
      </div>
    </section>
  );
}

function Tarjeta({ Icon, tint, valor, titulo, detalle }: { Icon: typeof Eye; tint: string; valor: number; titulo: string; detalle?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-3 shadow-sm">
      <span className={`w-8 h-8 rounded-lg flex items-center justify-center ${tint}`}><Icon size={16} /></span>
      <p className="font-display font-black text-2xl text-ink mt-1.5 tabular-nums">{valor}</p>
      <p className="text-xs font-semibold text-ink-soft leading-tight">{titulo}</p>
      {detalle && <p className="text-[0.7rem] text-muted mt-0.5">{detalle}</p>}
    </div>
  );
}

function Fila({ Icon, label, valor, extra }: { Icon: typeof Eye; label: string; valor: number; extra?: string }) {
  return (
    <div className="flex items-center gap-3 px-4 min-h-[52px]">
      <Icon size={18} className="text-muted shrink-0" />
      <span className="flex-1 text-sm text-ink-soft">{label}</span>
      <span className="text-right">
        <span className="font-display font-bold text-ink tabular-nums">{valor}</span>
        {extra && <span className="block text-[0.65rem] text-faint">{extra}</span>}
      </span>
    </div>
  );
}

// ------------------------------------------------------------
// Clientes Plus (030)
// ------------------------------------------------------------

function ClientesPlus({
  loading, report, failed, perk,
}: { loading: boolean; report?: PlusReport; failed: boolean; perk: string | null }) {
  // Sin 030 o con la consulta caída: el bloque no aparece. El resto de la
  // pantalla no depende de él.
  if (loading) return <div className="skeleton h-28 rounded-3xl" aria-busy="true" />;
  if (failed || !report) return null;

  if (!perk) {
    return (
      <Link
        href="/negocio/ajustes/#beneficio-plus"
        onClick={() => { void tap(); }}
        className="flex items-start gap-3 rounded-3xl border border-dashed border-amber-400 bg-amber-50 dark:bg-amber-500/10 p-4 active:scale-[0.99] transition"
      >
        <span className="text-2xl" aria-hidden>⭐</span>
        <span className="flex-1 min-w-0">
          <span className="block font-display font-bold text-ink">Clientes Plus</span>
          <span className="block text-sm text-ink-soft mt-0.5">
            Sumá un beneficio Plus y atraé a los clientes que más salen.
            {report.plus_followers > 0 && (
              <> {report.plus_followers} de tus seguidores {report.plus_followers === 1 ? 'es' : 'son'} Plus.</>
            )}
          </span>
          <span className="block text-sm font-bold text-amber-600 dark:text-amber-400 mt-1.5">Cargar beneficio Plus ›</span>
        </span>
      </Link>
    );
  }

  return (
    <section>
      <h2 className="flex items-center gap-2 font-display font-bold text-ink mb-2 px-1">
        <Star size={18} className="text-amber-500" fill="currentColor" /> Clientes Plus
      </h2>
      <div className="rounded-3xl border border-amber-300 dark:border-amber-500/40 bg-surface shadow-sm divide-y divide-line">
        <Fila Icon={Star} label="Clientes Plus que vinieron" valor={report.plus_people} />
        <Fila Icon={Ticket} label="Beneficios Plus usados" valor={report.perk_uses}
          extra={report.perk_value > 0 ? `${plataRedonda(report.perk_value)} en beneficios` : undefined} />
        <Fila Icon={Heart} label="Seguidores Plus" valor={report.plus_followers} />
      </div>
      <p className="text-[0.7rem] text-muted mt-1.5 px-1">Tu beneficio: {perk}. El valor es el que cargaste en Ajustes.</p>
    </section>
  );
}

// ------------------------------------------------------------
// Vacío
// ------------------------------------------------------------

function ComoTraerGente({ rubro }: { rubro: Rubro }) {
  // Lo que el rubro suele usar: "Reservar mesa" o "Pedir para retirar", "Pedir turno"…
  const acciones = [rubro.reserva.ofrecer && rubro.reserva.accion, rubro.pedido.ofrecer && rubro.pedido.accion]
    .filter(Boolean).map(a => `«${a}»`);
  const activar = `Que te puedan ${acciones.length ? `tocar ${acciones.join(' o ')}` : 'pedir'} desde tu página.`;
  const tips: { href: string; emoji: string; titulo: string; texto: string }[] = [
    { href: '/negocio/campanas/', emoji: '🏷️', titulo: 'Publicá una promo', texto: 'Un 2x1 o un descuento en un horario flojo es lo que más gente trae.' },
    { href: '/negocio/publicar/', emoji: '📸', titulo: 'Subí una historia', texto: `Lo que pasa hoy, como “${rubro.ejemploHistoria}”. Dura 24 h y aparece arriba de todo.` },
    { href: '/negocio/ajustes/#pedidos-reservas', emoji: '📅', titulo: 'Activá pedidos y reservas', texto: activar },
  ];
  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-sm">
      <h2 className="flex items-center gap-2 font-display font-bold text-ink"><Lightbulb size={18} className="text-amber-500" /> Para que te traiga más gente</h2>
      <div className="mt-3 space-y-2">
        {tips.map((t) => (
          <Link key={t.titulo} href={t.href} onClick={() => { void tap(); }}
            className="flex items-start gap-3 rounded-2xl bg-subtle p-3 active:scale-[0.99] transition">
            <span className="text-xl" aria-hidden>{t.emoji}</span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-ink">{t.titulo}</span>
              <span className="block text-xs text-muted">{t.texto}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

