'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';
import { onPwaChange, updateAvailable, applyUpdate } from '@/lib/pwa';
import { tap } from '@/lib/haptics';

/**
 * Lo que la PWA tiene que decir sin que se lo pidan, una vez que ya está en uso:
 *  - "Hay una versión nueva" (el worker nuevo está esperando).
 *  - La clase keyboard-open en el body, para esconder la barra inferior
 *    cuando el teclado ocupa media pantalla.
 *
 * Instalar, la presentación y los avisos son pantallas completas propias:
 * ver FirstRun.tsx. Antes "Instalá Pintó" era un cartelito abajo y pasaba
 * desapercibido.
 */
export function PwaPrompts() {
  const hayVersion = useSyncExternalStore(onPwaChange, updateAvailable, () => false);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      document.body.classList.toggle('keyboard-open', window.innerHeight - vv.height > 150);
    };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, []);

  if (!hayVersion) return null;

  return (
    <div role="status" className="fixed inset-x-3 z-[60] mx-auto max-w-md animate-slide-up"
      style={{ bottom: 'calc(4.75rem + env(safe-area-inset-bottom))' }}>
      <div className="flex items-center gap-3 rounded-2xl bg-ink text-canvas px-4 py-3 shadow-2xl">
        <RefreshCw size={18} aria-hidden />
        <p className="flex-1 text-sm font-medium">Hay una versión nueva de Pintó</p>
        <button onClick={() => { void tap(); applyUpdate(); }}
          className="min-h-[44px] px-4 rounded-xl bg-brand-500 text-white text-sm font-bold">
          Actualizar
        </button>
      </div>
    </div>
  );
}
