'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { golpe, exito, error as hapticError, tap } from '@/lib/haptics';
import { aISO, horariosDelDia, proximosDias, type HorarioNegocio } from '@/lib/pedido';
import { type Rubro } from '@/lib/rubro';
import { BottomSheet } from '@/components/social/BottomSheet';
import { ChipsDias, Confirmacion, SelectHora, Stepper } from './piezas';

/**
 * Pedir una reserva: día, hora, cuántos y una nota. No se paga nada: el
 * negocio confirma o no, y el aviso le llega al usuario.
 *
 * Las palabras vienen del rubro: "Reservar mesa" en un bar, "Pedir turno"
 * en una peluquería (sin cantidad de personas: se manda 1), "Reservar
 * lugar" en una actividad, "Reservar habitación" en un hotel.
 *
 * La hoja solo se abre con sesión (la página manda a /login antes).
 */
export function ReservaSheet({
  open, onClose, businessId, businessName, horarios, rubro,
}: {
  rubro: Rubro;
  open: boolean;
  onClose: () => void;
  businessId: string;
  businessName: string;
  horarios?: HorarioNegocio[] | null;
}) {
  const qc = useQueryClient();
  // Hoy, mañana y 5 días más. Se recalcula al abrir: una página abierta
  // desde ayer no puede ofrecer "Hoy" con la fecha vieja.
  const dias = useMemo(() => (open ? proximosDias(7) : []), [open]);
  const horasPorDia = useMemo(
    () => new Map(dias.map(d => [d.clave, horariosDelDia(d.fecha, horarios)])),
    [dias, horarios],
  );

  const [dia, setDia] = useState('');
  const [hora, setHora] = useState('');
  const [personas, setPersonas] = useState(2);
  const [nota, setNota] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [listo, setListo] = useState<{ code: string } | null>(null);

  // Al abrir: el primer día que tenga horarios (hoy puede estar terminado).
  useEffect(() => {
    if (!open) return;
    const primero = dias.find(d => (horasPorDia.get(d.clave)?.length ?? 0) > 0) ?? dias[0];
    setDia(primero?.clave ?? '');
    setErrorMsg(null);
    setListo(null);
  }, [open, dias, horasPorDia]);

  const horas = useMemo(() => horasPorDia.get(dia) ?? [], [horasPorDia, dia]);
  // Si la hora elegida no existe en el día nuevo, se toma la primera.
  useEffect(() => {
    if (!horas.includes(hora)) setHora(horas[0] ?? '');
  }, [horas, hora]);

  const cerrar = () => {
    if (enviando) return;
    onClose();
    // Se limpia al cerrar, no al abrir: así una reserva hecha no queda
    // precargada la próxima vez.
    if (listo) { setNota(''); setPersonas(2); }
  };

  const { conPersonas } = rubro.reserva;

  const enviar = async () => {
    const d = dias.find(x => x.clave === dia);
    if (!d || !hora || enviando) return;
    setEnviando(true);
    setErrorMsg(null);
    void golpe();
    const { data, error } = await supabase.rpc('create_business_request', {
      p_business_id: businessId,
      p_kind: 'booking',
      p_for_at: aISO(d.fecha, hora),
      p_party_size: conPersonas ? personas : 1,
      p_items: [],
      p_notes: nota.trim() || null,
    });
    setEnviando(false);
    if (error) {
      void hapticError();
      setErrorMsg(error.message || 'No se pudo enviar el pedido. Probá de nuevo.');
      return;
    }
    void exito();
    setListo({ code: (data as { code?: string } | null)?.code ?? '' });
    void qc.invalidateQueries({ queryKey: ['mis_pedidos'] });
  };

  return (
    <BottomSheet
      open={open}
      onClose={cerrar}
      title={listo ? rubro.reserva.listo : rubro.reserva.titulo(businessName)}
      labelledBy="titulo-reserva"
      footer={listo ? undefined : (
        <div>
          {errorMsg && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">{errorMsg}</p>}
          <button
            onClick={() => void enviar()}
            disabled={enviando || !hora}
            className="w-full min-h-[52px] rounded-2xl bg-brand-500 text-white font-bold disabled:opacity-60 active:scale-[0.98] transition"
          >
            {enviando ? 'Enviando…' : rubro.reserva.enviar}
          </button>
          <p className="text-[0.7rem] text-faint text-center mt-2">{rubro.reserva.pie}</p>
        </div>
      )}
    >
      {listo ? (
        <Confirmacion
          titulo="¡Listo!"
          texto={`Le avisamos a ${businessName}. Te llega un aviso cuando confirme.`}
          code={listo.code}
          onCerrar={cerrar}
        />
      ) : (
        <div className="space-y-5 pt-1">
          <section>
            <h3 className="text-sm font-semibold text-ink mb-2">¿Qué día?</h3>
            <ChipsDias dias={dias} elegido={dia} onElegir={k => { void tap(); setDia(k); }} />
          </section>

          <section>
            <h3 className="text-sm font-semibold text-ink mb-2">¿A qué hora?</h3>
            <SelectHora
              horas={horas}
              valor={hora}
              onCambiar={setHora}
              vacio="Ese día no hay horarios disponibles. Probá con otro."
            />
          </section>

          {conPersonas && (
            <section className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-ink">{rubro.reserva.personasPregunta}</h3>
                <p className="text-xs text-muted">{personas === 1 ? '1 persona' : `${personas} personas`}</p>
              </div>
              <Stepper
                qty={personas}
                nombre="persona"
                min={1}
                max={30}
                tacho={false}
                onChange={q => { void tap(); setPersonas(Math.max(1, Math.min(30, q))); }}
              />
            </section>
          )}

          <label className="block">
            <span className="text-sm font-semibold text-ink">Nota para el local <span className="font-normal text-faint">(opcional)</span></span>
            <textarea
              value={nota}
              onChange={e => setNota(e.target.value.slice(0, 300))}
              rows={2}
              maxLength={300}
              placeholder={rubro.reserva.notaEjemplo}
              className="mt-1.5 w-full rounded-xl border border-line-strong bg-surface px-3 py-2.5 text-base outline-none focus:border-brand-400 resize-none"
            />
            <span className="block text-right text-[0.7rem] text-faint">{nota.length}/300</span>
          </label>
        </div>
      )}
    </BottomSheet>
  );
}
