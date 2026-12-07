'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatMoney } from '@/lib/money';
import { golpe, exito, error as hapticError, tap } from '@/lib/haptics';
import {
  aISO, horariosDelDia, proximosDias, MAX_QTY, type HorarioNegocio, type PedidoState,
} from '@/lib/pedido';
import { type Rubro } from '@/lib/rubro';
import { BottomSheet } from '@/components/social/BottomSheet';
import { ChipsDias, Confirmacion, SelectHora, Stepper } from './piezas';

/**
 * El pedido para retirar: líneas, para cuándo, nota y "Hacer pedido"
 * ("Reservar" en una tienda: lib/rubro.ts). Se paga en el local al retirar;
 * los precios son de referencia y el total lo arma el servidor con el
 * catálogo de la base.
 */
export function PedidoSheet({
  open, onClose, onVerCatalogo, onNecesitaLogin, logueado, businessId, businessName, horarios, pedido, rubro,
}: {
  rubro: Rubro;
  open: boolean;
  onClose: () => void;
  onVerCatalogo: () => void;
  onNecesitaLogin: () => void;
  logueado: boolean;
  businessId: string;
  businessName: string;
  horarios?: HorarioNegocio[] | null;
  pedido: PedidoState;
}) {
  const qc = useQueryClient();
  const dias = useMemo(() => (open ? proximosDias(2) : []), [open]);
  const horasPorDia = useMemo(
    () => new Map(dias.map(d => [d.clave, horariosDelDia(d.fecha, horarios)])),
    [dias, horarios],
  );

  const [cuando, setCuando] = useState<'ya' | 'hora'>('ya');
  const [dia, setDia] = useState('');
  const [hora, setHora] = useState('');
  const [nota, setNota] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [listo, setListo] = useState<{ code: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const primero = dias.find(d => (horasPorDia.get(d.clave)?.length ?? 0) > 0) ?? dias[0];
    setDia(primero?.clave ?? '');
    setErrorMsg(null);
    setListo(null);
  }, [open, dias, horasPorDia]);

  const horas = useMemo(() => horasPorDia.get(dia) ?? [], [horasPorDia, dia]);
  useEffect(() => {
    if (!horas.includes(hora)) setHora(horas[0] ?? '');
  }, [horas, hora]);

  const cerrar = () => {
    if (enviando) return;
    onClose();
    if (listo) { setNota(''); setCuando('ya'); }
  };

  const enviar = async () => {
    if (enviando || !pedido.items.length) return;
    if (!logueado) { onNecesitaLogin(); return; }
    let forAt: string | null = null;
    if (cuando === 'hora') {
      const d = dias.find(x => x.clave === dia);
      if (!d || !hora) { setErrorMsg('Elegí para qué hora lo querés.'); return; }
      forAt = aISO(d.fecha, hora);
    }
    setEnviando(true);
    setErrorMsg(null);
    void golpe();
    const { data, error } = await supabase.rpc('create_business_request', {
      p_business_id: businessId,
      p_kind: 'pickup',
      p_for_at: forAt,
      p_party_size: null,
      p_items: pedido.items.map(i => ({ product_id: i.product_id, qty: i.qty })),
      p_notes: nota.trim() || null,
    });
    setEnviando(false);
    if (error) {
      void hapticError();
      setErrorMsg(error.message || 'No se pudo hacer el pedido. Probá de nuevo.');
      return;
    }
    void exito();
    pedido.clear();
    setListo({ code: (data as { code?: string } | null)?.code ?? '' });
    void qc.invalidateQueries({ queryKey: ['mis_pedidos'] });
  };

  const vacio = pedido.items.length === 0;

  return (
    <BottomSheet
      open={open}
      onClose={cerrar}
      title={listo ? 'Pedido hecho' : 'Tu pedido'}
      labelledBy="titulo-pedido"
      footer={listo || vacio ? undefined : (
        <div>
          {errorMsg && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">{errorMsg}</p>}
          <button
            onClick={() => void enviar()}
            disabled={enviando}
            className="w-full min-h-[52px] rounded-2xl bg-brand-500 text-white font-bold disabled:opacity-60 active:scale-[0.98] transition"
          >
            {enviando ? 'Enviando…' : rubro.pedido.enviar}
          </button>
          <p className="text-[0.7rem] text-faint text-center mt-2">
            No se cobra nada por la app. {logueado ? '' : 'Te vamos a pedir que entres a tu cuenta.'}
          </p>
        </div>
      )}
    >
      {listo ? (
        <Confirmacion
          titulo="¡Pedido enviado!"
          texto={`${businessName} ya lo recibió. Te avisamos cuando esté listo.`}
          code={listo.code}
          linkTexto="Ver mis pedidos"
          onCerrar={cerrar}
        />
      ) : vacio ? (
        <div className="text-center py-10 px-6">
          <p className="text-4xl mb-2">🛍️</p>
          <p className="font-medium text-ink-soft">Tu pedido está vacío</p>
          <p className="text-sm text-faint mt-1">Agregá algo de {rubro.elCatalogo} para empezar.</p>
          <button onClick={onVerCatalogo} className="mt-4 min-h-[44px] px-5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
            Ver {rubro.elCatalogo}
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          <ul className="divide-y divide-line">
            {pedido.items.map(i => (
              <li key={i.product_id} className="flex items-center gap-3 py-2.5">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-ink truncate">{i.name}</p>
                  <p className="text-xs text-muted">{formatMoney(i.price)} c/u</p>
                </div>
                <Stepper
                  qty={i.qty}
                  nombre={i.name}
                  max={MAX_QTY}
                  onChange={q => { void tap(); pedido.setQty(i.product_id, q); }}
                />
                <p className="w-20 text-right text-sm font-semibold text-ink">{formatMoney(i.price * i.qty)}</p>
              </li>
            ))}
          </ul>

          <div>
            <div className="flex items-center justify-between text-base">
              <span className="font-semibold text-ink">Total</span>
              <span className="font-bold text-ink">{formatMoney(pedido.total)}</span>
            </div>
            <p className="text-xs text-muted mt-0.5">Precios de referencia. Pagás en el local al retirar.</p>
          </div>

          <fieldset>
            <legend className="text-sm font-semibold text-ink mb-2">¿Para cuándo?</legend>
            <div role="radiogroup" className="grid grid-cols-2 gap-2">
              {([['ya', 'Cuanto antes'], ['hora', 'Elegir hora']] as const).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={cuando === v}
                  onClick={() => { void tap(); setCuando(v); }}
                  className={`min-h-[48px] rounded-xl border text-sm font-medium transition ${
                    cuando === v ? 'border-brand-500 bg-brand-500/10 text-ink' : 'border-line-strong text-muted'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {cuando === 'hora' && (
              <div className="mt-3 space-y-2 animate-fade-in">
                <ChipsDias dias={dias} elegido={dia} onElegir={k => { void tap(); setDia(k); }} />
                <SelectHora horas={horas} valor={hora} onCambiar={setHora} vacio="Ese día ya no hay horarios. Probá mañana." />
              </div>
            )}
          </fieldset>

          <label className="block">
            <span className="text-sm font-semibold text-ink">Nota para el local <span className="font-normal text-faint">(opcional)</span></span>
            <textarea
              value={nota}
              onChange={e => setNota(e.target.value.slice(0, 300))}
              rows={2}
              maxLength={300}
              placeholder={rubro.pedido.notaEjemplo}
              className="mt-1.5 w-full rounded-xl border border-line-strong bg-surface px-3 py-2.5 text-base outline-none focus:border-brand-400 resize-none"
            />
          </label>

          <button
            onClick={() => { void tap(); pedido.clear(); onClose(); }}
            className="flex items-center gap-1.5 min-h-[44px] text-xs font-medium text-faint"
          >
            <Trash2 size={13} /> Vaciar pedido
          </button>
        </div>
      )}
    </BottomSheet>
  );
}
