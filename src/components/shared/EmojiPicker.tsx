'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Smile } from 'lucide-react';

/**
 * Selector de emojis.
 *
 * Un set curado en vez de una librería: las librerías de emojis pesan entre
 * 200 KB y 1 MB porque traen el catálogo Unicode entero con nombres y
 * búsqueda en varios idiomas. Esto es un APK que se baja por datos móviles
 * en Catamarca; 60 emojis bien elegidos cubren el 95% de lo que se usa en
 * un chat para organizar una juntada.
 */

const GROUPS: { name: string; icon: string; emojis: string[] }[] = [
  {
    name: 'Frecuentes', icon: '⭐',
    emojis: ['😂', '❤️', '👍', '🙌', '🔥', '😍', '😎', '🥳', '💪', '🙏', '👏', '✨'],
  },
  {
    name: 'Caras', icon: '😀',
    emojis: ['😀', '😅', '😊', '😉', '🤣', '😘', '🤔', '😴', '🤯', '😭', '😤', '🤝'],
  },
  {
    name: 'Plan', icon: '🍻',
    emojis: ['🍻', '🍺', '☕', '🍕', '🍔', '🍦', '🎉', '🎂', '🎶', '⚽', '🏃', '🚴'],
  },
  {
    name: 'Señales', icon: '📍',
    emojis: ['📍', '🕐', '📅', '✅', '❌', '⚠️', '💸', '🚗', '🚌', '☔', '☀️', '🌙'],
  },
];

export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Cerrar al tocar fuera. Sin esto, en mobile el panel queda abierto
  // tapando el teclado y hay que adivinar cómo sacarlo. Escape hace lo
  // mismo desde el teclado y devuelve el foco al botón.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); toggleRef.current?.focus(); }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // preventDefault en mousedown: el toque no le saca el foco al input y en
  // Android no se cierra el teclado entre emoji y emoji. La acción va en
  // onClick, que es lo que también disparan Enter y Espacio: antes estaba en
  // onMouseDown y desde el teclado no se podía elegir nada.
  const keepFocus = (ev: MouseEvent) => ev.preventDefault();

  return (
    <div ref={ref} className="relative">
      <button
        ref={toggleRef}
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-label="Emojis"
        aria-expanded={open}
        aria-haspopup="true"
        className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition ${open ? 'bg-brand-100 text-brand-600' : 'text-faint hover:text-muted'}`}
      >
        <Smile size={20} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Elegir emoji"
          className="absolute bottom-full mb-2 left-0 w-[17.5rem] bg-surface rounded-2xl border border-line-strong shadow-xl overflow-hidden z-30"
        >
          <div className="grid grid-cols-6 gap-1 p-2.5 max-h-44 overflow-y-auto">
            {GROUPS[group].emojis.map(e => (
              <button
                key={e}
                type="button"
                aria-label={`Insertar ${e}`}
                onMouseDown={keepFocus}
                onClick={() => onPick(e)}
                className="text-2xl h-11 rounded-lg hover:bg-subtle focus-visible:ring-2 focus-visible:ring-brand-400 outline-none active:scale-90 transition"
              >
                {e}
              </button>
            ))}
          </div>
          <div className="flex border-t border-line bg-canvas/80" role="tablist">
            {GROUPS.map((g, i) => (
              <button
                key={g.name}
                type="button"
                role="tab"
                aria-selected={i === group}
                aria-label={g.name}
                onMouseDown={keepFocus}
                onClick={() => setGroup(i)}
                title={g.name}
                className={`flex-1 min-h-[44px] text-lg transition ${i === group ? 'bg-surface' : 'opacity-50'}`}
              >
                {g.icon}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
