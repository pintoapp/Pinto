'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { ArrowLeft, MapPin, Clock, Users, Heart, Share2, CalendarCheck, Store, UserPlus, ChevronRight } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Campaign, Reservation } from '@/types/database';
import { moderateContent } from '@/lib/moderation';
import { useCampaignTiers } from '@/lib/offers';
import { OfferLadder } from '@/components/shared/OfferLadder';
import Link from 'next/link';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { BeneficioPlus } from '@/components/plus/BeneficioPlus';
import { cuandoAbre, esErrorSoloPlus } from '@/lib/plus';
import { useRequiereApp } from '@/lib/vistaNavegador';

const TYPE_LABELS: Record<string, string> = {
  promo: '🏷️ Promo',
  group_promo: '👥 Promo Grupal',
  event: '🎉 Evento',
  time_slot: '⏰ Franja Horaria',
};

function CampaignDetailInner() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id');
  const router = useRouter();
  const { user, profile, role, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const [partySize, setPartySize] = useState(1);
  const { data: tiers } = useCampaignTiers(id);
  const [showMsgBox, setShowMsgBox] = useState(false);
  const [msgText, setMsgText] = useState('');
  const [msgError, setMsgError] = useState('');
  const [msgSent, setMsgSent] = useState(false);
  // Link compartido abierto en el navegador del celular: lo que necesita la
  // app abre la instalación (lib/vistaNavegador.ts).
  const app = useRequiereApp();

  const { data: campaign, isLoading, error: campaignError, refetch, isFetching } = useQuery({
    queryKey: ['campaign', id],
    queryFn: async () => {
      if (!id) return null;
      const data = await sb(supabase
        .from('campaigns')
        .select(`*, business:businesses(id, name, slug, address, phone, instagram, logo_url, description, plus_perk)`)
        .eq('id', id)
        .single());

      if (data && user) {
        // El builder de Supabase es perezoso: sin await ni .then() la
        // petición no sale nunca. Se dispara sin esperar (la vista no tiene
        // que demorarse por una métrica) y si falla, no pasa nada.
        void supabase.from('analytics_events').insert({
          event_type: 'campaign_view',
          user_id: user.id,
          campaign_id: id,
          business_id: data.business_id,
        }).then(() => undefined, () => undefined);
      }
      return data as (Campaign & { business: any; public_at?: string | null }) | null;
    },
    enabled: !!id,
  });

  const { data: isFavorited } = useQuery({
    queryKey: ['favorite', 'campaign', id, user?.id],
    queryFn: async () => {
      if (!user || !id) return false;
      const data = await sb(supabase.from('favorites').select('id').eq('user_id', user.id).eq('campaign_id', id).maybeSingle());
      return !!data;
    },
    enabled: !!user && !!id,
  });

  const { data: myReservation } = useQuery({
    queryKey: ['my_reservation', id, user?.id],
    queryFn: async () => {
      if (!user || !id) return null;
      const data = await sb(supabase.from('reservations').select('*').eq('campaign_id', id).eq('user_id', user.id).eq('status', 'confirmed').maybeSingle());
      return data as Reservation | null;
    },
    enabled: !!user && !!id,
  });

  const toggleFavorite = useMutation({
    mutationFn: async () => {
      if (!user) { router.push('/login'); return; }
      // Los errores se ignoraban: el corazón no cambiaba y nadie decía por qué.
      const { error } = isFavorited
        ? await supabase.from('favorites').delete().eq('user_id', user.id).eq('campaign_id', id)
        : await supabase.from('favorites').insert({ user_id: user.id, campaign_id: id });
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorite', 'campaign', id] });
      void queryClient.invalidateQueries({ queryKey: ['favorites'] });
    },
  });

  const reserve = useMutation({
    mutationFn: async () => {
      if (!user) { router.push('/login'); return; }
      const { error } = await supabase.from('reservations').insert({ campaign_id: id, user_id: user.id, party_size: partySize });
      if (error) throw error;
      void supabase.from('analytics_events')
        .insert({ event_type: 'reservation_created', user_id: user.id, campaign_id: id, business_id: campaign?.business_id })
        .then(() => undefined, () => undefined);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['my_reservation', id] });
      void queryClient.invalidateQueries({ queryKey: ['my_reservations'] });
    },
  });

  const cancelReservation = useMutation({
    mutationFn: async () => {
      if (!myReservation) return;
      const { error } = await supabase.from('reservations').update({ status: 'cancelled' }).eq('id', myReservation.id);
      if (error) throw error;
      void supabase.from('analytics_events')
        .insert({ event_type: 'reservation_cancelled', user_id: user!.id, campaign_id: id })
        .then(() => undefined, () => undefined);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['my_reservation', id] });
      void queryClient.invalidateQueries({ queryKey: ['my_reservations'] });
    },
  });

  const errorAccion =
    (reserve.error ?? cancelReservation.error ?? toggleFavorite.error) as Error | null;

  // ── Acceso anticipado Plus (030) ──
  // Mientras public_at esté en el futuro, solo Plus puede reservar (lo hace
  // cumplir la policy de reservations). Se re-dibuja solo cuando llega la
  // hora, para que el botón se habilite sin recargar.
  const esPlus = !!profile?.is_verified;
  const publicAt = campaign?.public_at ?? null;
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    if (!publicAt) return;
    const ms = new Date(publicAt).getTime() - Date.now();
    if (ms <= 0) { setAhora(Date.now()); return; }
    const t = setTimeout(() => setAhora(Date.now()), Math.min(ms + 500, 2_147_000_000));
    return () => clearTimeout(t);
  }, [publicAt]);
  const soloPlus = !!publicAt && new Date(publicAt).getTime() > ahora;

  // El insert lo rechazó la policy: la promo seguía siendo solo para Plus
  // (o el Plus se venció). Se refresca la promo y el perfil por si cambió.
  const rechazoSoloPlus = !!reserve.error && esErrorSoloPlus(reserve.error);
  useEffect(() => {
    if (!rechazoSoloPlus) return;
    void queryClient.invalidateQueries({ queryKey: ['campaign', id] });
    void queryClient.invalidateQueries({ queryKey: ['plus_program'] });
  }, [rechazoSoloPlus, queryClient, id]);
  const mensajeError = rechazoSoloPlus
    ? `Esta promo todavía es solo para Plus${publicAt ? `: abre para todos ${cuandoAbre(publicAt)}` : ''}.`
    : errorAccion?.message || 'No se pudo completar. Probá de nuevo.';

  // Ver la nota en planes/detalle: sin el id, la query queda deshabilitada
  // y `!id || isLoading` dejaba el spinner girando indefinidamente.
  if (isLoading || (authLoading && !!id)) return <PageSpinner onRetry={() => void refetch()} />;

  // Un fallo de red o de permisos no es "no existe": se dice y se ofrece reintentar.
  if (campaignError) return (
    <div className="flex flex-col items-center justify-center min-h-[70vh] text-faint px-6 text-center">
      <p className="text-4xl mb-3">😕</p>
      <p className="text-ink-soft font-medium">No se pudo cargar la promo</p>
      <p className="text-xs mt-1 break-words">{campaignError instanceof Error ? campaignError.message : 'Algo salió mal'}</p>
      <button onClick={() => void refetch()} disabled={isFetching}
        className="mt-4 min-h-[44px] px-5 py-2.5 bg-brand-500 text-white rounded-xl font-medium text-sm disabled:opacity-50">
        {isFetching ? 'Reintentando...' : 'Reintentar'}
      </button>
      <button onClick={() => router.push('/')} className="mt-2 min-h-[44px] text-brand-500 font-medium">Volver</button>
    </div>
  );

  if (!id || !campaign) return (
    <div className="flex flex-col items-center justify-center min-h-screen text-faint px-6 text-center">
      <p className="text-4xl mb-3">😕</p>
      <p>{!id ? 'No pudimos abrir la promo' : 'Campaña no encontrada'}</p>
      <button onClick={() => router.push('/')} className="mt-3 text-brand-500 font-medium">Volver</button>
    </div>
  );

  const startDate = new Date(campaign.starts_at);
  const endDate = new Date(campaign.ends_at);

  return (
    <div className="max-w-lg mx-auto pb-32" onClickCapture={app.interceptar}>
      {/* top = recorte del notch (ver perfil/ver): con top-0 el header se
          pegaba debajo de la barra de estado al scrollear en la PWA. */}
      <div className="sticky z-10 flex items-center justify-between px-4 py-3 glass" style={{ top: 'var(--sat, 0px)' }}>
        <button
          onClick={() => (window.history.length > 1 ? router.back() : router.push('/'))}
          aria-label="Volver"
          className="rounded-full bg-surface/50 min-w-[44px] min-h-[44px] flex items-center justify-center"><ArrowLeft size={20} /></button>
        <div className="flex gap-2">
          <button
            onClick={() => { if (!app.pedir('guardar esta promo')) toggleFavorite.mutate(); }}
            disabled={toggleFavorite.isPending}
            aria-label={isFavorited ? 'Quitar de favoritos' : 'Agregar a favoritos'}
            aria-pressed={!!isFavorited}
            className="rounded-full bg-surface/50 min-w-[44px] min-h-[44px] flex items-center justify-center">
            <Heart size={20} className={isFavorited ? 'fill-red-500 text-red-500' : 'text-muted'} />
          </button>
        </div>
      </div>

      {campaign.banner_image_url && (
        <div className="h-48 bg-subtle"><img src={campaign.banner_image_url} alt="" className="w-full h-full object-cover" /></div>
      )}

      <div className="px-4 pt-4 space-y-4">
        <div className="flex flex-wrap gap-2">
          <span className="text-xs font-semibold px-3 py-1 rounded-full bg-brand-50 text-brand-600">{TYPE_LABELS[campaign.type]}</span>
          {campaign.is_free && <span className="text-xs font-semibold px-3 py-1 rounded-full bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300">Gratis</span>}
          {campaign.is_featured && <span className="text-xs font-semibold px-3 py-1 rounded-full bg-yellow-50 text-yellow-600 dark:bg-yellow-500/15 dark:text-yellow-300">⭐ Destacado</span>}
          {soloPlus && esPlus && (
            <span className="text-xs font-semibold px-3 py-1 rounded-full border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
              ⭐ Acceso anticipado Plus
            </span>
          )}
        </div>

        <h1 className="text-xl font-display font-bold">{campaign.title}</h1>
        <p className="text-muted text-sm leading-relaxed">{campaign.full_description || campaign.short_description}</p>

        {campaign.business?.plus_perk && role !== 'business' && (
          <BeneficioPlus perk={campaign.business.plus_perk} esPlus={esPlus} className="max-w-full" />
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="bg-canvas rounded-xl p-3">
            <div className="flex items-center gap-1.5 text-xs text-faint mb-0.5"><Clock size={12} /> Cuándo</div>
            <p className="text-sm font-medium">{startDate.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' })}</p>
            <p className="text-xs text-muted">{startDate.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })} - {endDate.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}</p>
          </div>
          {campaign.max_capacity && (
            <div className="bg-canvas rounded-xl p-3">
              <div className="flex items-center gap-1.5 text-xs text-faint mb-0.5"><Users size={12} /> Capacidad</div>
              <p className="text-sm font-medium">{campaign.max_capacity} lugares</p>
              {campaign.min_group_size && <p className="text-xs text-muted">Mín. {campaign.min_group_size} personas</p>}
            </div>
          )}
          {campaign.price_text && (
            <div className="bg-canvas rounded-xl p-3">
              <div className="text-xs text-faint mb-0.5">💰 Precio</div>
              <p className="text-sm font-medium">{campaign.price_text}</p>
            </div>
          )}
        </div>

        {/* La oferta con sus condiciones. El tamaño del grupo que el usuario
            elija abajo mueve el escalón resaltado en tiempo real. */}
        {tiers && tiers.length > 0 && (
          <OfferLadder
            tiers={tiers}
            partySize={partySize}
            conditions={{
              valid_weekdays: (campaign as any).valid_weekdays,
              valid_from_time: (campaign as any).valid_from_time,
              valid_until_time: (campaign as any).valid_until_time,
              terms: (campaign as any).terms,
            }}
          />
        )}

        {campaign.business && (
          <button
            onClick={() => router.push(`/local?slug=${campaign.business.slug}`)}
            className="w-full flex items-center gap-3 p-3 bg-surface border border-line rounded-xl shadow-sm"
          >
            <div className="w-10 h-10 rounded-xl bg-accent-50 flex items-center justify-center text-accent-500"><Store size={18} /></div>
            <div className="flex-1 text-left">
              <p className="font-semibold text-sm">{campaign.business.name}</p>
              {campaign.business.address && <p className="text-xs text-faint flex items-center gap-0.5"><MapPin size={10} /> {campaign.business.address}</p>}
            </div>
          </button>
        )}

        {/* Social Plans for this campaign — users only */}
        {id && role !== 'business' && <CampaignPlans campaignId={id} />}

        {/* Message the business */}
        {role !== 'business' && campaign.business && (
          <div className="px-4 pt-2 pb-4">
            {msgSent ? (
              <Link href="/mensajes"
                className="w-full flex items-center justify-center gap-2 py-3 bg-green-50 border border-green-200 text-green-700 font-bold rounded-xl text-sm">
                ✅ Consulta enviada — ver mis mensajes
              </Link>
            ) : !showMsgBox ? (
              <button onClick={() => { if (app.pedir('consultarle al negocio')) return; if (user) setShowMsgBox(true); else router.push('/login'); }}
                className="w-full flex items-center justify-center gap-2 py-3 bg-surface border-2 border-dashed border-brand-200 text-brand-500 font-bold rounded-xl text-sm hover:border-brand-400 transition">
                💬 Consultale al negocio
              </button>
            ) : (
              <div className="bg-surface rounded-2xl border border-line shadow-lg p-4 space-y-3">
                <p className="text-sm font-bold">💬 Mensaje para {campaign.business.name}</p>
                {msgError && <p className="text-xs text-red-500">{msgError}</p>}
                <textarea aria-label="Tu consulta para el negocio" value={msgText} onChange={e => { setMsgText(e.target.value); setMsgError(''); }}
                  placeholder="Ej: ¿Hasta qué hora es válida la promo? ¿Puedo ir con niños?"
                  className="w-full px-3 py-2.5 rounded-xl border border-line-strong text-sm focus:border-brand-400 outline-none resize-none" rows={3} />
                <div className="flex gap-2">
                  <button onClick={async () => {
                    if (!msgText.trim() || !user) return;
                    // Los mensajes a negocios no pasaban por ningún filtro.
                    const check = moderateContent(msgText);
                    if (!check.ok) { setMsgError(check.reason); return; }

                    const { error: sendErr } = await supabase.from('business_messages').insert({
                      business_id: campaign.business.id,
                      user_id: user.id,
                      campaign_id: campaign.id,
                      sender_role: 'user',
                      message: msgText.trim(),
                    });
                    // El error se ignoraba y el alert() de éxito salía igual:
                    // el usuario creía que había enviado la consulta.
                    if (sendErr) { setMsgError('No se pudo enviar. Probá de nuevo.'); return; }

                    setMsgText(''); setMsgError(''); setShowMsgBox(false); setMsgSent(true);
                  }} disabled={!msgText.trim()}
                    className="flex-1 py-2.5 bg-brand-500 text-white font-bold rounded-xl text-sm disabled:opacity-40">
                    Enviar ✉️
                  </button>
                  <button onClick={() => setShowMsgBox(false)} className="px-4 py-2.5 text-faint text-sm font-medium">Cancelar</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* La barra se apoya arriba del BottomNav (4rem) más el recorte del
          home indicator del iPhone: con bottom-16 a secas quedaba tapada. */}
      <div
        className="fixed inset-x-0 z-40 p-4 glass border-t border-line"
        style={{ bottom: 'calc(4rem + env(safe-area-inset-bottom))' }}
      >
        <div className="max-w-lg mx-auto">
          {errorAccion && (
            <p role="alert" className="text-xs text-red-500 text-center mb-2">
              {mensajeError}
            </p>
          )}
          {myReservation ? (
            <div className="flex items-center gap-2">
              <Link
                href={`/reservas/qr?id=${myReservation.id}`}
                className="flex-1 bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300 px-3 py-3 rounded-xl text-center min-h-[44px]"
              >
                <CalendarCheck size={16} className="inline mr-1" />
                <span className="text-sm font-medium">Reservado ({myReservation.party_size} pers.) · Ver mi QR</span>
              </Link>
              <button
                onClick={() => { if (window.confirm('¿Cancelar tu reserva?')) cancelReservation.mutate(); }}
                disabled={cancelReservation.isPending}
                className="text-sm text-red-500 font-medium px-3 py-3 min-h-[44px] disabled:opacity-50"
              >
                {cancelReservation.isPending ? 'Cancelando...' : 'Cancelar'}
              </button>
            </div>
          ) : campaign.requires_reservation && role !== 'business' && soloPlus && !esPlus ? (
            <div className="space-y-2">
              <button disabled
                className="w-full py-3 bg-subtle text-muted font-semibold rounded-xl min-h-[44px] cursor-not-allowed">
                Abre para todos {cuandoAbre(publicAt!)}
              </button>
              <Link href="/plus" className="flex items-center justify-center gap-1 min-h-[36px] text-sm font-semibold text-amber-700 dark:text-amber-300">
                ⭐ Con Plus la reservás ya <ChevronRight size={14} />
              </Link>
            </div>
          ) : campaign.requires_reservation && role !== 'business' ? (
            <div className="flex items-center gap-3">
              {/* Antes el contador solo aparecía con min_group_size. Con la
                  escalera de descuentos el grupo importa siempre: es lo que
                  determina qué beneficio se desbloquea. */}
              {((tiers?.length ?? 0) > 1 || (campaign.min_group_size ?? 0) > 1) && (
                <div className="flex items-center bg-subtle rounded-xl">
                  <button onClick={() => setPartySize(Math.max(1, partySize - 1))} aria-label="Una persona menos" className="min-w-[44px] min-h-[44px] text-lg">-</button>
                  <span className="px-2 text-sm font-medium" aria-live="polite">{partySize}</span>
                  <button onClick={() => setPartySize(partySize + 1)} aria-label="Una persona más" className="min-w-[44px] min-h-[44px] text-lg">+</button>
                </div>
              )}
              <button onClick={() => { if (!app.pedir('reservar')) reserve.mutate(); }} disabled={reserve.isPending || authLoading}
                className="flex-1 py-3 bg-brand-500 text-white font-semibold rounded-xl hover:bg-brand-600 disabled:opacity-50 transition shadow-md shadow-brand-500/20">
                {reserve.isPending ? 'Reservando...' : '¡Me sumo! 🙋'}
              </button>
            </div>
          ) : role === 'business' ? (
            <div className="text-center text-sm text-muted py-2">Como negocio no podés reservar promociones</div>
          ) : (
            <div className="text-center text-sm text-muted py-2">No requiere reserva — ¡presentate directamente!</div>
          )}
        </div>
      </div>
    </div>
  );
}

function CampaignPlans({ campaignId }: { campaignId: string }) {
  const { user, role } = useAuth();
  const router = useRouter();
  const app = useRequiereApp();

  // Antes cualquier error se tragaba y se mostraba "Nadie armó un plan
  // todavía". Ahora se propaga (sb) y se ofrece reintentar.
  const { data: plans, isLoading, error, refetch } = useQuery({
    queryKey: ['campaign_plans', campaignId],
    queryFn: async () => {
      const data = await sb(supabase.from('social_plans')
        .select('*, creator:profiles!creator_id(full_name)')
        .eq('campaign_id', campaignId).eq('status', 'open').eq('visibility', 'public')
        .order('plan_date')
        .limit(20));
      return data ?? [];
    },
    enabled: !!campaignId,
  });

  return (
    <div className="px-4 pt-2 pb-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-sm">👥 Planes para esta promo</h3>
        {role !== 'business' && (
          <button
            onClick={() => { if (app.pedir('armar un plan')) return; router.push(user ? `/planes/crear?campaign=${campaignId}` : '/login'); }}
            className="flex items-center gap-1 text-xs font-medium text-brand-500 bg-brand-50 px-3 py-2.5 min-h-[36px] rounded-full"
          >
            <UserPlus size={12} /> Armar plan
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-6 text-accent-400"><div className="spinner-sm" /></div>
      ) : error ? (
        <div className="text-center py-4">
          <p className="text-xs text-faint">No se pudieron cargar los planes.</p>
          <button onClick={() => void refetch()} className="mt-1 min-h-[44px] text-xs font-medium text-brand-500">Reintentar</button>
        </div>
      ) : !plans?.length ? (
        <p className="text-xs text-faint text-center py-4">Nadie armó un plan todavía.</p>
      ) : (
        plans.map((p: any) => (
          <Link key={p.id} href={`/planes/detalle?id=${p.id}`}
            className="flex items-center gap-3 p-3 bg-surface rounded-xl border border-line shadow-sm">
            <div className="flex-1 min-w-0">
              <h4 className="font-medium text-sm truncate">{p.title}</h4>
              <p className="text-xs text-faint">
                {p.creator?.full_name} · <Users size={10} className="inline" /> {p.members_count ?? 0}/{p.max_members}
              </p>
            </div>
            <ChevronRight size={14} className="text-faint" />
          </Link>
        ))
      )}
    </div>
  );
}

export default function CampaignDetailPage() {
  return <Suspense fallback={<PageSpinner />}><CampaignDetailInner /></Suspense>;
}
