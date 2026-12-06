'use client';

import Link from 'next/link';
import { Minus, Plus, Trash2, CheckCircle2 } from 'lucide-react';
import type { Dia } from '@/lib/pedido';

/** − cantidad + (con tacho cuando queda uno y se puede quitar). */
export function Stepper({
  qty, nombre, onChange, min = 0, max = 99, tacho = true,
}: {
  qty: number;
  nombre: string;
  onChange: (q: number) => void;
  min?: number;
  max?: number;
  /** Con min 0, el "−" en 1 muestra un tacho (quitar). */
  tacho?: boolean;
}) {
  const quita = tacho && min === 0 && qty === 1;
  return (
    <div className="flex items-center rounded-full border border-line-strong bg-surface shrink-0">
      <button
        type="button"
        onClick={() => onChange(qty - 1)}
        disabled={qty <= min}
        aria-label={quita ? `Quitar ${nombre}` : `Uno menos de ${nombre}`}
        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-ink disabled:opacity-40 active:scale-90 transition"
      >
        {quita ? <Trash2 size={15} /> : <Minus size={16} />}
      </button>
      <span className="min-w-[1.5rem] text-center text-sm font-bold text-ink" aria-live="polite">{qty}</span>
      <button
        type="button"
        onClick={() => onChange(qty + 1)}
        disabled={qty >= max}
        aria-label={`Uno más de ${nombre}`}
        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-ink disabled:opacity-40 active:scale-90 transition"
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

/** Fila de chips de día que se desliza en horizontal. */
export function ChipsDias({
  dias, elegido, onElegir,
}: {
  dias: Dia[];
  elegido: string;
  onElegir: (clave: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Día" className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1">
      {dias.map(d => (
        <button
          key={d.clave}
          type="button"
          role="radio"
          aria-checked={elegido === d.clave}
          onClick={() => onElegir(d.clave)}
          className={`shrink-0 min-h-[44px] px-4 rounded-full border text-sm font-medium transition ${
            elegido === d.clave ? 'border-brand-500 bg-brand-500 text-white' : 'border-line-strong text-ink-soft bg-surface'
          }`}
        >
          {d.etiqueta}
        </button>
      ))}
    </div>
  );
}

/** Selector de hora: un <select> nativo, que en el celular abre la rueda del sistema. */
export function SelectHora({
  horas, valor, onCambiar, vacio,
}: {
  horas: string[];
  valor: string;
  onCambiar: (h: string) => void;
  vacio: string;
}) {
  if (!horas.length) return <p className="rounded-xl bg-subtle p-3 text-sm text-muted">{vacio}</p>;
  return (
    <select
      value={valor}
      onChange={e => onCambiar(e.target.value)}
      aria-label="Hora"
      className="w-full min-h-[48px] rounded-xl border border-line-strong bg-surface px-3 text-base text-ink outline-none focus:border-brand-400"
    >
      {horas.map(h => <option key={h} value={h}>{h} h</option>)}
    </select>
  );
}

/** Lo que se ve en la hoja después de pedir o reservar. */
export function Confirmacion({
  titulo, texto, code, onCerrar, linkTexto = 'Ver mis reservas',
}: {
  titulo: string;
  texto: string;
  code: string;
  onCerrar: () => void;
  linkTexto?: string;
}) {
  return (
    <div className="text-center py-4 animate-fade-in" role="status">
      <CheckCircle2 size={52} className="mx-auto text-green-500" />
      <p className="mt-3 font-display font-bold text-xl text-ink">{titulo}</p>
      <p className="mt-1 text-sm text-muted px-2">{texto}</p>
      <p className="mt-5 text-xs text-muted">Tu código</p>
      <p className="font-display font-black text-5xl tracking-[0.2em] text-ink mt-1" aria-label={`Código ${code.split('').join(' ')}`}>
        {code}
      </p>
      <p className="mt-1 text-xs text-faint">Decilo en el local</p>
      <div className="mt-6 flex flex-col gap-2">
        <Link
          href="/pedidos"
          onClick={onCerrar}
          className="min-h-[48px] rounded-xl bg-brand-500 text-white font-semibold flex items-center justify-center"
        >
          {linkTexto}
        </Link>
        <button type="button" onClick={onCerrar} className="min-h-[44px] text-sm font-medium text-muted">
          Listo
        </button>
      </div>
    </div>
  );
}
