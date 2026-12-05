'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Share, PlusSquare, MoreVertical, Download, Check, Chrome, Compass } from 'lucide-react';
import { installMode, onPwaChange, promptInstall, openInChrome, isIOS, isSamsungBrowser, type InstallMode } from '@/lib/pwa';
import { PushCard } from '@/components/pwa/PushCard';
import { exito } from '@/lib/haptics';

/**
 * Instalar Pintó sin tienda.
 *
 * Igual que SouthFit: la app se agrega a la pantalla de inicio desde el
 * navegador. En Android con Chrome es un toque; en iPhone son dos pasos en
 * Safari y la pantalla los muestra con los mismos íconos que va a ver.
 */
export default function InstalarPage() {
  const modo = useSyncExternalStore<InstallMode>(onPwaChange, installMode, () => 'desktop');
  const [instalada, setInstalada] = useState(false);
  const [url, setUrl] = useState('');

  useEffect(() => { setUrl(window.location.origin + window.location.pathname.replace(/instalar\/?$/, '')); }, []);

  const instalar = async () => {
    if (await promptInstall()) {
      setInstalada(true);
      void exito();
    }
  };

  return (
    <div className="max-w-md mx-auto px-5 pt-8 pb-28">
      <div className="text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/icons/icon-192.png`} alt="" width={88} height={88}
          className="mx-auto rounded-[22px] shadow-xl" />
        <h1 className="mt-4 text-2xl font-display font-extrabold text-ink">Instalá Pintó</h1>
        <p className="mt-1 text-sm text-muted">
          Sin Play Store ni App Store. Pesa menos que una foto, se actualiza sola y te avisa de tus planes, reservas y mensajes.
        </p>
      </div>

      <div className="mt-8 space-y-4">
        {(modo === 'installed' || instalada) && (
          <div className="rounded-2xl bg-green-50 dark:bg-green-500/10 p-4 flex items-center gap-3 text-green-700 dark:text-green-300">
            <Check aria-hidden /> <p className="text-sm font-semibold">¡Listo! Pintó ya está en tu pantalla de inicio.</p>
          </div>
        )}

        {modo === 'prompt' && !instalada && (
          <button onClick={instalar}
            className="w-full min-h-[56px] rounded-2xl bg-gradient-to-r from-brand-500 to-accent-500 text-white text-base font-bold shadow-lg flex items-center justify-center gap-2">
            <Download size={20} aria-hidden /> Instalar ahora
          </button>
        )}

        {modo === 'ios' && (
          <ol className="space-y-3">
            <Paso n={1} icono={<Share size={20} aria-hidden />}>
              Tocá <b>Compartir</b> en la barra de Safari (el cuadrado con la flecha para arriba).
            </Paso>
            <Paso n={2} icono={<PlusSquare size={20} aria-hidden />}>
              Bajá y elegí <b>Agregar a inicio</b>. Después tocá <b>Agregar</b>.
            </Paso>
            <Paso n={3} icono={<Compass size={20} aria-hidden />}>
              Abrí Pintó desde el ícono nuevo y activá los avisos.
            </Paso>
          </ol>
        )}

        {modo === 'ios-other' && (
          <Aviso>
            En iPhone, solo Safari puede instalar apps. Copiá este link y abrilo en Safari:
            <code className="block mt-2 break-all text-xs bg-subtle rounded-lg p-2 selectable">{url}</code>
          </Aviso>
        )}

        {modo === 'in-app' && (
          <Aviso>
            Estás dentro de {isIOS() ? 'otra app' : 'WhatsApp o Instagram'}. Abrí Pintó en el navegador para instalarla:
            {isIOS()
              ? <span className="block mt-2">tocá <b>⋯</b> y elegí <b>Abrir en Safari</b>.</span>
              : (
                <button onClick={() => openInChrome()}
                  className="mt-3 w-full min-h-[44px] rounded-xl bg-brand-500 text-white text-sm font-bold flex items-center justify-center gap-2">
                  <Chrome size={18} aria-hidden /> Abrir en Chrome
                </button>
              )}
          </Aviso>
        )}

        {modo === 'use-chrome' && (
          <div className="space-y-3">
            <Aviso>
              El navegador de tu teléfono no puede instalar apps ni mandarte avisos. Abrí Pintó en <b>Chrome</b>{' '}
              y se instala con un toque. Si no tenés Chrome, se abre Play Store para bajarlo (es gratis).
            </Aviso>
            <button onClick={() => openInChrome()}
              className="w-full min-h-[56px] rounded-2xl bg-gradient-to-r from-brand-500 to-accent-500 text-white text-base font-bold shadow-lg flex items-center justify-center gap-2">
              <Chrome size={20} aria-hidden /> Abrir en Chrome
            </button>
          </div>
        )}

        {modo === 'manual' && (
          <ol className="space-y-3">
            {isSamsungBrowser() ? (
              <>
                <Paso n={1} icono={<MoreVertical size={20} aria-hidden />}>Tocá el menú <b>≡</b> de abajo a la derecha.</Paso>
                <Paso n={2} icono={<Download size={20} aria-hidden />}>Elegí <b>Agregar página a</b> → <b>Pantalla de inicio</b>.</Paso>
              </>
            ) : (
              <>
                <Paso n={1} icono={<MoreVertical size={20} aria-hidden />}>Tocá el menú <b>⋮</b> del navegador (arriba a la derecha).</Paso>
                <Paso n={2} icono={<Download size={20} aria-hidden />}>Elegí <b>Instalar app</b> o <b>Agregar a pantalla de inicio</b>.</Paso>
              </>
            )}
            <li className="text-xs text-muted px-1">
              ¿No aparece la opción?{' '}
              <button onClick={() => openInChrome()} className="font-semibold text-brand-500 underline min-h-[44px]">Abrila en Chrome</button>.
            </li>
          </ol>
        )}

        {modo === 'desktop' && (
          <Aviso>
            Pintó está pensada para el celular. Abrí este link desde tu teléfono:
            <code className="block mt-2 break-all text-xs bg-subtle rounded-lg p-2 selectable">{url}</code>
            En la computadora también podés instalarla con el ícono <b>⊕</b> de la barra de direcciones de Chrome o Edge.
          </Aviso>
        )}

        {(modo === 'installed' || instalada) && <PushCard />}
      </div>

      <Link href="/" className="mt-8 block text-center text-sm font-semibold text-muted min-h-[44px] leading-[44px]">
        Seguir en el navegador
      </Link>
    </div>
  );
}

function Paso({ n, icono, children }: { n: number; icono: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4">
      <span className="w-9 h-9 shrink-0 rounded-full bg-brand-500 text-white font-bold flex items-center justify-center">{n}</span>
      <p className="flex-1 text-sm text-ink-soft">{children}</p>
      <span className="text-brand-500">{icono}</span>
    </li>
  );
}

function Aviso({ children }: { children: React.ReactNode }) {
  return <div className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-soft">{children}</div>;
}
