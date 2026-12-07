'use client';

import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { sb } from '@/lib/sb';
import type { Business } from '@/types/database';

/**
 * El negocio del usuario logueado. UNA sola consulta, UNA sola clave.
 *
 * Antes cada pantalla de /negocio tenía su propia copia con su propia clave
 * (['my_business'], ['business','me'], ['my_business_loyalty', uid]…). Al
 * crear el negocio, /negocio/nuevo invalidaba ['my_business'] pero el panel
 * leía ['business','me',uid]: el panel seguía diciendo "Creá tu negocio",
 * el dueño lo volvía a crear y quedaba con DOS. Con dos, cada `.maybeSingle()`
 * fallaba y todas las pantallas del negocio se rompían a la vez.
 *
 * La base ahora tiene un índice único por dueño (023_fixes_negocio.sql), y
 * acá se pide el más viejo con limit(1) para que un duplicado viejo, si
 * quedó alguno, no tire abajo la pantalla.
 *
 * Ojo con el error: quien use este hook tiene que mostrar un estado de
 * error cuando `error` venga cargado, NUNCA el botón "Crear mi negocio".
 * Un corte de red no significa que el negocio no exista.
 */
export const MY_BUSINESS_KEY = ['business', 'me'] as const;

export function myBusinessKey(userId: string | undefined) {
  return [...MY_BUSINESS_KEY, userId] as const;
}

export function useMyBusiness({ enabled = true }: { enabled?: boolean } = {}) {
  const { user, loading: authLoading } = useAuth();

  const query = useQuery<Business | null>({
    queryKey: myBusinessKey(user?.id),
    queryFn: async () => {
      const rows = await sb(
        supabase
          .from('businesses')
          .select('*, category:business_categories(name, icon, kind, slug, catalog_label, booking_label)')
          .eq('owner_user_id', user!.id)
          .order('created_at', { ascending: true })
          .limit(1),
      );
      return ((rows ?? [])[0] as Business | undefined) ?? null;
    },
    // `enabled: false` lo usa la barra inferior para no pedir el negocio a
    // quien no es dueño de uno.
    enabled: !!user && enabled,
    staleTime: 60_000,
  });

  return {
    ...query,
    business: query.data ?? null,
    // Sin usuario todavía (auth resolviendo) también es "cargando": si no,
    // la pantalla mostraba "no tenés negocio" durante un instante.
    isLoading: authLoading || (!!user && enabled && query.isLoading),
  };
}

/**
 * Link de WhatsApp a partir de lo que cargó el negocio.
 *
 * Antes se le pegaba siempre "549" adelante: un número cargado como
 * "+54 9 383 412-3456" terminaba en wa.me/549549383..., y uno de otro país
 * quedaba inservible. wa.me espera el número internacional sin "+", y para
 * celulares de Argentina el formato es 54 9 + característica (sin 0) +
 * número (sin 15).
 *
 * Devuelve null si no queda un número razonable.
 */
export function whatsappLink(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  let d = trimmed.replace(/\D/g, '');
  if (!d) return null;

  if (d.startsWith('00')) d = d.slice(2);

  const international = trimmed.startsWith('+') || raw.trim().startsWith('00');
  if (international || d.startsWith('54')) {
    if (d.startsWith('54')) {
      let rest = d.slice(2);
      if (rest.startsWith('9')) rest = rest.slice(1);
      rest = stripArgentineLocal(rest);
      d = `549${rest}`;
    }
    // Otro país: se usa tal cual.
  } else {
    d = `549${stripArgentineLocal(d)}`;
  }

  return d.length >= 10 && d.length <= 15 ? `https://wa.me/${d}` : null;
}

/** "0383 15 4123456" → "3834123456": saca el 0 de la característica y el 15. */
function stripArgentineLocal(n: string): string {
  let d = n.replace(/^0+/, '');
  // Con el 15 un número local tiene 12 dígitos (10 + "15"). La
  // característica mide 2 a 4 dígitos; el 15 va justo después.
  if (d.length === 12) {
    for (const areaLen of [4, 3, 2]) {
      if (d.slice(areaLen, areaLen + 2) === '15') {
        d = d.slice(0, areaLen) + d.slice(areaLen + 2);
        break;
      }
    }
  }
  return d;
}
