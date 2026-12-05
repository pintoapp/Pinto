'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell, BellOff, Check, Chrome, Copy, Download, MapPin, MessageCircle, MoreHorizontal,
  MoreVertical, PlusSquare, Share, ShoppingBag, Sparkles,
} from 'lucide-react';
import {
  BASE, installMode, isMobile, isStandalone, onPwaChange, openInChrome, promptInstall,
  pushState, enablePush, isSamsungBrowser, type InstallMode,
} from '@/lib/pwa';
import { setPushActive } from '@/lib/notifications';
import { Onboarding, ONBOARDING_KEY } from '@/components/shared/Onboarding';
import { tap, exito, error as hapticError } from '@/lib/haptics';

/**
 * Primer contacto con Pintó, en este orden:
 *
 *   1. INSTALAR. Apenas se abre el link en un celular, sin instalar: una
 *      pantalla completa que explica qué es y deja instalar con un toque
 *      (o guía según el navegador). Un cartelito abajo se ignora; esto no.
 *      "Seguir en el navegador" la cierra hasta la próxima visita.
 *   2. PRESENTACIÓN (3 pasos), una sola vez.
 *   3. AVISOS. Pantalla completa propia para pedir el permiso. Es lo que
 *      hace volver a la gente: si queda escondido en el perfil, nadie lo
 *      activa. El permiso se pide recién al tocar el botón (iOS y Firefox
 *      ignoran el pedido si no sale de un toque) y con contexto, porque un
 *      "no" del sistema ya no se puede volver a preguntar desde la app.
 */

const INSTALL_SKIP = 'pinto:install-skip';   // sessionStorage: hasta la próxima visita
const PUSH_ASKED = 'pinto:push-asked';       // localStorage: "más tarde" lo pospone 3 días

type Etapa = 'install' | 'installed-ok' | 'onboarding' | 'push' | null;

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

  const siguiente = useCallback(async (desde: Etapa) => {
    if (desde === null || desde === 'install') {
      const enNavegadorDelCelu = isMobile() && !isStandalone();
      // Desde un mail (cambiar contraseña) o una página legal no se corta el paso.
      const sinPortada = /\/(instalar|actualizar-clave|recuperar-clave|privacidad|seguridad-infantil)/.test(window.location.pathname);
      if (desde === null && enNavegadorDelCelu && !sinPortada && !leer(globalThis.sessionStorage, INSTALL_SKIP)) {
        setEtapa('install');
        return;
      }
    }
    if (/\/(actualizar-clave|recuperar-clave)/.test(window.location.pathname)) { setEtapa(null); return; }
    if ((desde === null || desde === 'install' || desde === 'installed-ok') && !leer(globalThis.localStorage, ONBOARDING_KEY)) {
      setEtapa('onboarding');
      return;
    }
    setEtapa((await corresponderPedirAvisos()) ? 'push' : null);
  }, []);

  useEffect(() => {
    setMontado(true);
    void siguiente(null);
  }, [siguiente]);

  if (!montado || etapa === null) return null;

  if (etapa === 'onboarding') return <Onboarding onDone={() => void siguiente('onboarding')} />;

  return createPortal(
    <div className="fixed inset-0 z-[80] bg-canvas overflow-y-auto"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {etapa === 'install' && (
        <PantallaInstalar
          onInstalada={() => setEtapa('installed-ok')}
          onSaltar={() => { escribir(globalThis.sessionStorage, INSTALL_SKIP, '1'); void siguiente('install'); }}
        />
      )}
      {etapa === 'installed-ok' && <PantallaInstalada onSeguir={() => void siguiente('installed-ok')} />}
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
    <div className="relative h-56 flex items-center justify-center overflow-hidden" aria-hidden>
      {/* Fondo: lo que hay en la ciudad, flotando hacia arriba */}
      {BURBUJAS.map((e, i) => (
        <span key={i} className="absolute text-2xl animate-drift"
          style={{ left: `${8 + i * 11.5}%`, bottom: 0, animationDelay: `${i * 0.75}s` }}>
          {e}
        </span>
      ))}
      <div className="absolute w-44 h-44 rounded-full bg-gradient-to-br from-brand-500/25 to-accent-500/25 blur-2xl" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`${BASE}/icons/icon-192.png`} alt="" width={112} height={112}
        className="relative rounded-[28px] shadow-2xl animate-bounce-in" />
    </div>
  );
}

const BENEFICIOS = [
  { Icon: MapPin, t: 'Promos y planes cerca tuyo', d: 'Lo que pasa hoy en tu ciudad, en un solo lugar.' },
  { Icon: ShoppingBag, t: 'Pedís y pagás sin vueltas', d: 'Mirás la carta, pagás con Mercado Pago y retirás.' },
  { Icon: MessageCircle, t: 'Hablás con los negocios', d: 'Sin buscar el WhatsApp ni el Instagram de nadie.' },
];

function PantallaInstalar({ onInstalada, onSaltar }: { onInstalada: () => void; onSaltar: () => void }) {
  const modo = useSyncExternalStore<InstallMode>(onPwaChange, installMode, () => 'desktop');
  const [copiado, setCopiado] = useState(false);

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
        <h1 className="text-[1.7rem] leading-tight font-display font-extrabold text-ink">
          Bienvenido a <span className="text-gradient">Pintó</span>
        </h1>
        <p className="mt-2 text-sm text-muted">
          Instalala en tu celular: sin Play Store, ocupa casi nada y se actualiza sola.
        </p>
      </div>

      <ul className="mt-6 space-y-3">
        {BENEFICIOS.map(({ Icon, t, d }, i) => (
          <li key={t} className="flex items-center gap-3 rounded-2xl bg-surface border border-line p-3.5 animate-slide-up"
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

      <div className="space-y-3 animate-slide-up" style={{ animationDelay: '.7s' }}>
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

        <button onClick={() => { void tap(); onSaltar(); }}
          className="w-full min-h-[44px] text-sm font-medium text-faint">
          Seguir en el navegador
        </button>
      </div>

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

function PantallaInstalada({ onSeguir }: { onSeguir: () => void }) {
  return (
    <div className="max-w-md mx-auto min-h-full flex flex-col items-center justify-center text-center px-8">
      <div className="w-24 h-24 rounded-full bg-green-500 text-white flex items-center justify-center animate-bounce-in shadow-xl">
        <Check size={48} strokeWidth={3} aria-hidden />
      </div>
      <h1 className="mt-6 text-2xl font-display font-extrabold text-ink animate-slide-up">¡Pintó quedó instalada!</h1>
      <p className="mt-2 text-sm text-muted animate-slide-up" style={{ animationDelay: '.1s' }}>
        Ya la tenés en tu pantalla de inicio. Abrila desde ahí para usarla a pantalla completa.
      </p>
      <div className="w-full mt-8 animate-slide-up" style={{ animationDelay: '.2s' }}>
        <BotonGrande onClick={() => { void tap(); onSeguir(); }}>Seguir</BotonGrande>
      </div>
    </div>
  );
}

// ------------------------------------------------------------
// 3. Avisos
// ------------------------------------------------------------

const EJEMPLOS = [
  { e: '🔔', t: '¡Tu pedido está listo!', d: 'Pasá a retirarlo por Café Central · #K7Q' },
  { e: '🙋', t: 'Martina se sumó a tu plan', d: 'Ya son 4: desbloquearon el 35 % OFF' },
  { e: '🔥', t: 'Bar La Esquina', d: '2x1 en tragos hasta las 21. ¿Pinta?' },
];

function PantallaAvisos({ onListo }: { onListo: () => void }) {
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
        <h1 className="text-[1.6rem] leading-tight font-display font-extrabold text-ink">
          {activado ? '¡Listo! Te vamos a avisar' : 'No te pierdas nada'}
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
          {activado ? 'Entrar' : error ? 'Seguir sin avisos' : 'Ahora no'}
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
