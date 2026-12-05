'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Bell, BellOff, BellRing, Smartphone } from 'lucide-react';
import { pushState, enablePush, onPwaChange, openInChrome, type PushState } from '@/lib/pwa';
import { setPushActive } from '@/lib/notifications';
import { exito, error as hapticError } from '@/lib/haptics';

/**
 * "Activá los avisos". El permiso de notificaciones solo se pide desde un
 * toque y con contexto: un cartel del sistema sin explicación se rechaza, y
 * rechazado ya no se puede volver a pedir desde la app.
 *
 * `compact` es para la bandeja de Avisos; sin él, para el perfil.
 */
export function PushCard({ compact = false }: { compact?: boolean }) {
  const [estado, setEstado] = useState<PushState | null>(null);
  const [cargando, setCargando] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const refrescar = useCallback(() => { void pushState().then(setEstado); }, []);
  useEffect(() => { refrescar(); return onPwaChange(refrescar); }, [refrescar]);

  if (!estado || estado === 'unsupported' || estado === 'no-config') return null;
  if (estado === 'enabled') {
    return compact ? null : (
      <div className="flex items-center gap-3 rounded-2xl bg-green-50 dark:bg-green-500/10 px-4 py-3 text-sm text-green-700 dark:text-green-300">
        <BellRing size={18} aria-hidden /> Avisos activados en este teléfono
      </div>
    );
  }

  const activar = async () => {
    setCargando(true);
    setMsg(null);
    try {
      await enablePush();
      setPushActive(true);
      void exito();
    } catch (e) {
      void hapticError();
      setMsg((e as Error).message);
    } finally {
      setCargando(false);
      refrescar();
    }
  };

  if (estado === 'use-chrome') {
    return (
      <div className="rounded-2xl border border-line bg-surface p-4">
        <div className="flex items-start gap-3">
          <Smartphone className="text-brand-500 shrink-0 mt-0.5" size={20} aria-hidden />
          <div className="flex-1">
            <p className="text-sm font-bold text-ink">Para recibir avisos, abrí Pintó en Chrome</p>
            <p className="text-xs text-muted mt-1">El navegador de tu teléfono no permite notificaciones de apps web.</p>
          </div>
        </div>
        <button onClick={() => openInChrome()}
          className="mt-3 w-full min-h-[44px] rounded-xl bg-brand-500 text-white text-sm font-bold">
          Abrir en Chrome
        </button>
      </div>
    );
  }

  if (estado === 'ios-install') {
    return (
      <div className="rounded-2xl border border-line bg-surface p-4">
        <div className="flex items-start gap-3">
          <Smartphone className="text-brand-500 shrink-0 mt-0.5" size={20} aria-hidden />
          <div className="flex-1">
            <p className="text-sm font-bold text-ink">Para recibir avisos en iPhone, instalá Pintó</p>
            <p className="text-xs text-muted mt-1">Apple solo permite notificaciones a las apps agregadas a la pantalla de inicio.</p>
          </div>
        </div>
        <Link href="/instalar/" className="mt-3 flex min-h-[44px] items-center justify-center rounded-xl bg-brand-500 text-white text-sm font-bold">
          Ver cómo (20 segundos)
        </Link>
      </div>
    );
  }

  if (estado === 'denied') {
    return (
      <div className="rounded-2xl border border-line bg-surface p-4 flex items-start gap-3">
        <BellOff className="text-muted shrink-0 mt-0.5" size={20} aria-hidden />
        <div>
          <p className="text-sm font-bold text-ink">Los avisos están bloqueados</p>
          <p className="text-xs text-muted mt-1">
            Tocá el candado junto a la dirección (o Ajustes de la app → Notificaciones) y permitilas. Después volvé acá.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-2xl ${compact ? 'bg-brand-50 dark:bg-brand-500/10' : 'border border-line bg-surface'} p-4`}>
      <div className="flex items-start gap-3">
        <Bell className="text-brand-500 shrink-0 mt-0.5" size={20} aria-hidden />
        <div className="flex-1">
          <p className="text-sm font-bold text-ink">Enterate al instante</p>
          <p className="text-xs text-muted mt-1">
            Cuando alguien se suma a tu plan, te responde un negocio o tu pedido está listo. Nada de spam.
          </p>
        </div>
      </div>
      <button onClick={activar} disabled={cargando}
        className="mt-3 w-full min-h-[44px] rounded-xl bg-brand-500 text-white text-sm font-bold disabled:opacity-60">
        {cargando ? 'Activando…' : 'Activar avisos'}
      </button>
      {msg && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{msg}</p>}
    </div>
  );
}
