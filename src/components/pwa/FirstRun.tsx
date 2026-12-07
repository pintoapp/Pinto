'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell, BellOff, Check, Chrome, Copy, Download, MapPin, MessageCircle, MoreHorizontal,
  MoreVertical, PlusSquare, Share, ShoppingBag, Sparkles, X,
} from 'lucide-react';
import {
  BASE, installMode, isMobile, isStandalone, onPwaChange, openInChrome, promptInstall,
  pushState, enablePush, isSamsungBrowser, justInstalled, alreadyInstalled, type InstallMode,
} from '@/lib/pwa';
import { esPortada } from '@/lib/portada';
import { setPushActive } from '@/lib/notifications';
import { Onboarding, ONBOARDING_KEY } from '@/components/shared/Onboarding';
import { tap, exito, error as hapticError } from '@/lib/haptics';
import { onPedirInstalar } from '@/lib/vistaNavegador';
import { LinksLegales } from '@/components/shared/LinksLegales';

/**
 * Primer contacto con Pintó.
 *
 * EN EL NAVEGADOR DEL CELULAR (lib/portada.ts): solo la portada. Descripción
 * y botón de instalar, sin la app detrás y sin "seguir en el navegador".
 * Terminada la instalación, en el mismo navegador, se ofrece activar los
 * avisos (en Android el permiso y la suscripción que se dan en Chrome valen
 * para la app instalada: es el mismo sitio). Después queda un "¡Listo!" y
 * nada más: la persona vuelve a donde tocó el link y abre Pintó desde el
 * ícono. En iPhone los avisos solo andan con la app abierta desde inicio:
 * se piden ahí.
 *
 * EN UNA PÁGINA COMPARTIDA (un negocio, una promo, un plan: ver
 * lib/vistaNavegador.ts), la misma pantalla de instalar se abre encima
 * cuando la persona toca "Instalar" en la barra de abajo o algo que necesita
 * la app (reservar, seguir…), con el motivo arriba y una X para volver a lo
 * que estaba mirando.
 *
 * EN LA APP INSTALADA (o en la compu), la primera vez:
 *   1. PRESENTACIÓN (3 pasos), una sola vez.
 *   2. AVISOS. Pantalla completa propia para pedir el permiso. Es lo que
 *      hace volver a la gente: si queda escondido en el perfil, nadie lo
 *      activa. El permiso se pide recién al tocar el botón (iOS y Firefox
 *      ignoran el pedido si no sale de un toque) y con contexto, porque un
 *      "no" del sistema ya no se puede volver a preguntar desde la app.
 */

const PUSH_ASKED = 'pinto:push-asked';       // localStorage: "más tarde" lo pospone 3 días

type Etapa = 'install' | 'install-push' | 'installed-ok' | 'ya-instalada' | 'onboarding' | 'push' | null;

const leer = (s: Storage | undefined, k: string) => { try { return s?.getItem(k) ?? null; } catch { return null; } };
const escribir = (s: Storage | undefined, k: string, v: string) => { try { s?.setItem(k, v); } catch { /* storage bloqueado */ } };

async function corresponderPedirAvisos(): Promise<boolean> {
  const pospuesto = Number(leer(globalThis.localStorage, PUSH_ASKED) || 0);
  if (pospuesto > Date.now()) return false;
  return (await pushState()) === 'enable';
}

export function FirstRun() {
  const [etapa, setEtapa] = useState<Etapa>(null);
  const [montado, setMontado] = useState(false);
  // Abierta a pedido desde una página compartida: se puede cerrar.
  const [aPedido, setAPedido] = useState<{ motivo?: string } | null>(null);

  const siguiente = useCallback(async (desde: Etapa) => {
    if (desde === null) {
      if (esPortada()) {
        setEtapa((await alreadyInstalled()) ? 'ya-instalada' : 'install');
        return;
      }
      // Celular, en el navegador, por un link de mail o una página legal:
      // se muestra esa página y nada encima.
      if (isMobile() && !isStandalone()) return;
    }
    if (/\/(confirmado|actualizar-clave|recuperar-clave)/.test(window.location.pathname)) { setEtapa(null); return; }
    if (desde === null && !leer(globalThis.localStorage, ONBOARDING_KEY)) {
      setEtapa('onboarding');
      return;
    }
    setEtapa((await corresponderPedirAvisos()) ? 'push' : null);
  }, []);

  useEffect(() => {
    setMontado(true);
    void siguiente(null);
  }, [siguiente]);

  useEffect(() => onPedirInstalar((motivo) => {
    setAPedido({ motivo });
    void alreadyInstalled().then((ya) => setEtapa(ya ? 'ya-instalada' : 'install'), () => setEtapa('install'));
  }), []);

  const cerrar = useCallback(() => { setAPedido(null); setEtapa(null); }, []);

  if (!montado || etapa === null) return null;

  if (etapa === 'onboarding') return <Onboarding onDone={() => void siguiente('onboarding')} />;

  return createPortal(
    <div className="fixed inset-0 z-[80] bg-canvas overflow-y-auto"
      role={aPedido ? 'dialog' : undefined} aria-modal={aPedido ? true : undefined}
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {aPedido && etapa !== 'push' && (
        <button onClick={() => { void tap(); cerrar(); }} aria-label="Cerrar y seguir mirando"
          className="fixed z-[82] right-3 min-w-[44px] min-h-[44px] rounded-full bg-subtle text-muted flex items-center justify-center"
          style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}>
          <X size={20} aria-hidden />
        </button>
      )}
      {etapa === 'install' && (
        <PantallaInstalar motivo={aPedido?.motivo} conLegales={!aPedido} onInstalada={() => {
          // Sin esperar a pushState(): la pantalla cambia al instante y, si
          // los avisos no se pueden pedir acá, se salta al "¡Listo!".
          setEtapa('install-push');
          void pushState().then((st) => { if (st !== 'enable') setEtapa('installed-ok'); });
        }} />
      )}
      {etapa === 'install-push' && (
        <PantallaAvisos instalando onListo={() => {
          escribir(globalThis.localStorage, PUSH_ASKED, String(Date.now() + 3 * 86_400_000));
          setEtapa('installed-ok');
        }} />
      )}
      {etapa === 'installed-ok' && <PantallaInstalada />}
      {etapa === 'ya-instalada' && <PantallaInstalada yaEstaba />}
      {etapa === 'push' && (
        <PantallaAvisos onListo={() => {
          escribir(globalThis.localStorage, PUSH_ASKED, String(Date.now() + 3 * 86_400_000));
          setEtapa(null);
        }} />
      )}
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------
// 1. Instalar
// ------------------------------------------------------------

const BURBUJAS = ['☕', '🍕', '🎉', '🍻', '🛍️', '💃', '🍔', '🎶'];

function Heroe() {
  return (
    <div className="relative h-44 shrink-0 flex items-center justify-center overflow-hidden" aria-hidden>
      {/* Fondo: lo que hay en la ciudad, flotando hacia arriba */}
      {BURBUJAS.map((e, i) => (
        <span key={i} className="absolute text-2xl animate-drift"
          style={{ left: `${8 + i * 11.5}%`, bottom: 0, animationDelay: `${i * 0.75}s` }}>
          {e}
        </span>
      ))}
      <div className="absolute w-44 h-44 rounded-full bg-gradient-to-br from-brand-500/25 to-accent-500/25 blur-2xl" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`${BASE}/icons/icon-192.png`} alt="" width={96} height={96}
        className="relative rounded-[24px] shadow-2xl animate-bounce-in" />
    </div>
  );
}

const BENEFICIOS = [
  { Icon: MapPin, t: 'Promos y planes cerca tuyo', d: 'Lo que pasa hoy en tu ciudad, en un solo lugar.' },
  { Icon: ShoppingBag, t: 'Lo que ofrece cada lugar', d: 'Productos, servicios y promos, con precios y fotos antes de ir.' },
  { Icon: MessageCircle, t: 'Hablás con los negocios', d: 'Sin buscar el WhatsApp ni el Instagram de nadie.' },
  { Icon: Bell, t: 'Te avisamos al toque', d: 'Promos nuevas, respuestas y planes, como un mensaje.' },
];

function PantallaInstalar({ onInstalada, motivo, conLegales = true }: {
  onInstalada: () => void;
  /** Por qué se abrió (desde una página compartida): "Para reservar, instalá Pintó…". */
  motivo?: string;
  /** Los links legales del pie: en la portada sí; abierta encima de una página, ya los tiene la página. */
  conLegales?: boolean;
}) {
  const modo = useSyncExternalStore<InstallMode>(onPwaChange, installMode, () => 'desktop');
  const instaladaPorMenu = useSyncExternalStore(onPwaChange, justInstalled, () => false);
  const [copiado, setCopiado] = useState(false);

  // Instalada desde el menú del navegador (⋮ → Instalar app), sin el botón.
  useEffect(() => { if (instaladaPorMenu) { void exito(); onInstalada(); } }, [instaladaPorMenu, onInstalada]);

  const instalar = async () => {
    void tap();
    if (await promptInstall()) { void exito(); onInstalada(); }
  };
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${BASE}/`);
      setCopiado(true);
      void exito();
    } catch { /* sin portapapeles: el link igual se ve en pantalla */ }
  };

  return (
    <div className={`max-w-md mx-auto min-h-full flex flex-col px-6 ${modo === 'ios' ? 'pb-20' : 'pb-6'}`}>
      <Heroe />

      <div className="text-center animate-slide-up" style={{ animationDelay: '.15s' }}>
        {motivo && (
          <p className="mb-3 rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 text-sm font-semibold px-4 py-2.5">
            {motivo}
          </p>
        )}
        <h1 className="text-[1.7rem] leading-tight font-display font-extrabold text-ink">
          Bienvenido a <span className="text-gradient">Pintó</span>
        </h1>
        <p className="mt-2 text-sm text-muted">
          Instalala en tu celular: sin Play Store, ocupa casi nada y se actualiza sola.
        </p>
      </div>

      <ul className="mt-5 space-y-2.5">
        {BENEFICIOS.map(({ Icon, t, d }, i) => (
          <li key={t} className="flex items-center gap-3 rounded-2xl bg-surface border border-line px-3.5 py-3 animate-slide-up"
            style={{ animationDelay: `${0.3 + i * 0.12}s` }}>
            <span className="w-10 h-10 shrink-0 rounded-xl bg-brand-50 dark:bg-brand-500/15 text-brand-500 flex items-center justify-center">
              <Icon size={20} aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold text-ink">{t}</p>
              <p className="text-xs text-muted">{d}</p>
            </div>
          </li>
        ))}
      </ul>

      <div className="flex-1 min-h-6" />

      {/* Pegado abajo: en un teléfono chico el botón no puede quedar fuera de la pantalla. */}
      <div className="sticky bottom-0 -mx-6 px-6 pt-4 pb-3 space-y-3 bg-gradient-to-t from-canvas via-canvas to-transparent animate-slide-up"
        style={{ animationDelay: '.7s' }}>
        {modo === 'prompt' && (
          <BotonGrande onClick={instalar}><Download size={20} aria-hidden /> Instalar Pintó</BotonGrande>
        )}

        {(modo === 'use-chrome' || (modo === 'in-app' && !/iPhone|iPad/.test(navigator.userAgent))) && (
          <>
            <p className="text-xs text-center text-muted">
              {modo === 'in-app' ? 'Estás dentro de otra app.' : 'El navegador de tu teléfono no puede instalar apps.'}{' '}
              En Chrome es un toque (si no lo tenés, se abre Play Store).
            </p>
            <BotonGrande onClick={() => { void tap(); openInChrome(); }}>
              <Chrome size={20} aria-hidden /> Abrir en Chrome
            </BotonGrande>
          </>
        )}

        {modo === 'manual' && (
          <div className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-soft space-y-2">
            {isSamsungBrowser() ? (
              <>
                <Linea Icon={MoreVertical}>Tocá el menú <b>≡</b> de abajo a la derecha.</Linea>
                <Linea Icon={Download}>Elegí <b>Agregar página a</b> → <b>Pantalla de inicio</b>.</Linea>
              </>
            ) : (
              <>
                <Linea Icon={MoreVertical}>Tocá el menú <b>⋮</b> de arriba a la derecha.</Linea>
                <Linea Icon={Download}>Elegí <b>Instalar app</b> o <b>Agregar a pantalla de inicio</b>.</Linea>
              </>
            )}
            <button onClick={() => openInChrome()} className="text-xs font-semibold text-brand-500 underline min-h-[44px]">
              ¿No aparece? Abrila en Chrome
            </button>
          </div>
        )}

        {modo === 'ios' && (
          <div className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-soft space-y-2.5">
            <Linea Icon={Share}>Tocá <b>Compartir</b> en la barra de Safari. (Si no lo ves, está dentro de <b>⋯</b>.)</Linea>
            <Linea Icon={PlusSquare}>Elegí <b>Agregar a inicio</b> y tocá <b>Agregar</b>.</Linea>
            <Linea Icon={Sparkles}>Abrí Pintó desde el ícono nuevo.</Linea>
            <Linea Icon={Bell}>Ahí te pedimos activar los avisos: en iPhone solo andan con la app abierta desde el ícono.</Linea>
          </div>
        )}

        {(modo === 'ios-other' || (modo === 'in-app' && /iPhone|iPad/.test(navigator.userAgent))) && (
          <div className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-soft">
            <p>En iPhone solo <b>Safari</b> instala apps. Copiá el link y pegalo en Safari:</p>
            <BotonGrande onClick={copiar} className="mt-3">
              {copiado ? <><Check size={20} aria-hidden /> Link copiado</> : <><Copy size={20} aria-hidden /> Copiar link</>}
            </BotonGrande>
            {modo === 'in-app' && (
              <p className="text-xs text-muted mt-2">O tocá <MoreHorizontal size={14} className="inline" aria-hidden /> y elegí <b>Abrir en Safari</b>.</p>
            )}
          </div>
        )}
      </div>

      {/* Pie legal, chico. Navegación dura: con la portada puesta la app no
          está montada y la página nueva tiene que cargar de cero. */}
      {conLegales && <LinksLegales duro className={modo === 'ios' ? 'pb-8' : ''} />}

      {/* iPhone: flecha que señala la barra de Safari, abajo */}
      {modo === 'ios' && (
        // El centrado va en un contenedor y la animación en otro: si
        // comparten elemento, el transform de la animación pisa el centrado.
        <div className="fixed inset-x-0 z-[81] flex justify-center pointer-events-none"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 4px)' }} aria-hidden>
          <div className="flex flex-col items-center text-brand-500 animate-bob">
            <span className="text-[0.7rem] font-bold bg-brand-500 text-white rounded-full px-2.5 py-1 shadow-lg">Compartir está acá abajo</span>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 20l-7-8h4V4h6v8h4z" /></svg>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Fin del recorrido en el navegador: no hay botón ni "seguir". La persona
 * vuelve a donde tocó el link y abre Pintó desde el ícono.
 */
function PantallaInstalada({ yaEstaba = false }: { yaEstaba?: boolean }) {
  return (
    <div className="max-w-md mx-auto min-h-full flex flex-col items-center justify-center text-center px-8 py-10">
      <div className="relative">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${BASE}/icons/icon-192.png`} alt="" width={104} height={104}
          className="rounded-[26px] shadow-2xl animate-bounce-in" />
        <span className="absolute -right-3 -bottom-3 w-11 h-11 rounded-full bg-green-500 text-white flex items-center justify-center shadow-lg ring-4 ring-canvas animate-bounce-in"
          style={{ animationDelay: '.35s', animationFillMode: 'both' }}>
          <Check size={24} strokeWidth={3} aria-hidden />
        </span>
      </div>
      <h1 className="mt-8 text-2xl font-display font-extrabold text-ink animate-slide-up" style={{ animationDelay: '.2s' }}>
        {yaEstaba ? 'Ya tenés Pintó instalada' : '¡Listo, Pintó ya está en tu celular!'}
      </h1>
      <p className="mt-3 text-sm text-muted animate-slide-up" style={{ animationDelay: '.3s' }}>
        Buscá el ícono de Pintó en tu pantalla de inicio y abrila desde ahí.
      </p>
      {!yaEstaba && (
        <p className="mt-2 text-xs text-faint animate-slide-up" style={{ animationDelay: '.4s' }}>
          Puede tardar unos segundos en aparecer.
        </p>
      )}
      <p className="mt-8 text-sm font-medium text-ink-soft animate-fade-in" style={{ animationDelay: '.6s', animationFillMode: 'both' }}>
        Ya podés cerrar esta página.
      </p>
    </div>
  );
}

// ------------------------------------------------------------
// 3. Avisos
// ------------------------------------------------------------

const EJEMPLOS = [
  { e: '💈', t: 'Barbería Norte confirmó tu turno', d: 'Hoy 18:30 · te esperan' },
  { e: '🙋', t: 'Martina se sumó a tu plan', d: 'Ya son 4: desbloquearon el 35 % OFF' },
  { e: '🔥', t: 'Bar La Esquina', d: '2x1 en tragos hasta las 21. ¿Pinta?' },
];

function PantallaAvisos({ onListo, instalando = false }: { onListo: () => void; instalando?: boolean }) {
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activado, setActivado] = useState(false);

  const activar = async () => {
    void tap();
    setCargando(true);
    setError(null);
    try {
      await enablePush();
      setPushActive(true);
      setActivado(true);
      void exito();
      setTimeout(onListo, 1400);
    } catch (e) {
      void hapticError();
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  };

  return (
    <div className="max-w-md mx-auto min-h-full flex flex-col px-6 pb-6">
      <div className="pt-10 flex justify-center">
        <div className="relative">
          <div className="absolute inset-0 rounded-full bg-brand-500/20 blur-xl" aria-hidden />
          <div className={`relative w-24 h-24 rounded-[28px] bg-gradient-to-br from-brand-500 to-accent-500 text-white flex items-center justify-center shadow-2xl ${activado ? 'animate-bounce-in' : 'animate-ring'}`}>
            {activado ? <Check size={46} strokeWidth={3} aria-hidden /> : <Bell size={44} aria-hidden />}
          </div>
        </div>
      </div>

      <div className="text-center mt-6 animate-slide-up">
        {instalando && !activado && (
          <p className="inline-flex items-center gap-1.5 rounded-full bg-green-50 dark:bg-green-500/15 text-green-700 dark:text-green-300 text-xs font-bold px-3 py-1 mb-3">
            <Check size={14} strokeWidth={3} aria-hidden /> Pintó quedó instalada · último paso
          </p>
        )}
        <h1 className="text-[1.6rem] leading-tight font-display font-extrabold text-ink">
          {activado ? '¡Listo! Te vamos a avisar' : instalando ? 'Activá los avisos' : 'No te pierdas nada'}
        </h1>
        <p className="mt-2 text-sm text-muted">
          Activá los avisos y enterate al toque cuando pasa algo que te importa. Solo lo tuyo, nada de spam.
        </p>
      </div>

      {/* Así se van a ver: notificaciones de ejemplo que entran de a una */}
      <div className="mt-6 space-y-2.5" aria-hidden>
        {EJEMPLOS.map((n, i) => (
          <div key={n.t} className="flex items-center gap-3 rounded-2xl bg-surface border border-line shadow-sm p-3 animate-slide-up"
            style={{ animationDelay: `${0.25 + i * 0.35}s` }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`${BASE}/icons/icon-192.png`} alt="" width={36} height={36} className="rounded-lg shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[0.8rem] font-bold text-ink truncate">{n.e} {n.t}</p>
              <p className="text-xs text-muted truncate">{n.d}</p>
            </div>
            <span className="text-[0.65rem] text-faint shrink-0">ahora</span>
          </div>
        ))}
      </div>

      <div className="flex-1 min-h-6" />

      <div className="space-y-3">
        {error && (
          <div role="alert" className="rounded-2xl bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 text-sm p-3 flex gap-2">
            <BellOff size={18} className="shrink-0 mt-0.5" aria-hidden /> {error}
          </div>
        )}
        {!activado && (
          <BotonGrande onClick={activar} disabled={cargando} pulso>
            <Bell size={20} aria-hidden /> {cargando ? 'Activando…' : 'Activar avisos'}
          </BotonGrande>
        )}
        <button onClick={() => { void tap(); onListo(); }}
          className="w-full min-h-[44px] text-sm font-medium text-faint">
          {activado ? (instalando ? 'Seguir' : 'Entrar') : error ? 'Seguir sin avisos' : 'Ahora no'}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------

function BotonGrande({ children, onClick, disabled, pulso, className = '' }: {
  children: React.ReactNode; onClick: () => void; disabled?: boolean; pulso?: boolean; className?: string;
}) {
  return (
    <button onClick={onClick} disabled={disabled}
      className={`w-full min-h-[56px] rounded-2xl bg-gradient-to-r from-brand-500 to-accent-500 text-white text-base font-bold shadow-lg flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-60 ${pulso ? 'animate-glow' : ''} ${className}`}>
      {children}
    </button>
  );
}

function Linea({ Icon, children }: { Icon: typeof Share; children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2.5">
      <Icon size={18} className="text-brand-500 shrink-0 mt-0.5" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
