'use client';

import { useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { ArrowLeft, Calendar, MapPin, Users, Clock, MessageCircle, Check, X, UserPlus, Share2 } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ProfileCard } from '@/components/shared/ProfileCard';
import { AnilloPlus } from '@/components/plus/AnilloPlus';
import { useCampaignTiers } from '@/lib/offers';
import { OfferLadder } from '@/components/shared/OfferLadder';
import Link from 'next/link';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { QueryState } from '@/components/shared/QueryState';
import { compartirPlan } from '@/lib/compartir';
import { tap, exito, error as hapticoError } from '@/lib/haptics';
import { useBlockedIds } from '@/lib/blocks';
import { useUserLocation } from '@/lib/geolocation';
import { useRequiereApp } from '@/lib/vistaNavegador';

function PlanDetailInner() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id');
  const router = useRouter();
  const { user, role } = useAuth();
  const queryClient = useQueryClient();
  const [joinMsg, setJoinMsg] = useState('');
  const [showJoinForm, setShowJoinForm] = useState(false);
  const [joinError, setJoinError] = useState('');
  // Errores de las acciones del creador / miembro (aceptar, cancelar, salir).
  const [actionError, setActionError] = useState('');
  const [shareError, setShareError] = useState('');
  // Link compartido abierto en el navegador del celular: sumarse necesita la
  // app y abre la instalación (lib/vistaNavegador.ts).
  const app = useRequiereApp();

  const { data: plan, isLoading, error: planError, refetch: refetchPlan, isFetching: fetchingPlan } = useQuery({
    queryKey: ['plan', id],
    queryFn: async () => {
      if (!id) return null;
      const data = await sb(supabase
        .from('social_plans')
        .select(`*, creator:profiles!creator_id(id, full_name, avatar_url, is_verified, reputation_score, bio, birth_year, show_age,
                    plans_created_count, plans_joined_count, interests_text, zone:zones(name)),
                  campaign:campaigns(id, title, short_description, valid_weekdays, valid_from_time, valid_until_time, terms,
                    business:businesses(name, address)),
                  category:plan_categories(name, emoji)`)
        .eq('id', id).single());
      return data;
    },
    enabled: !!id,
  });

  const { data: members } = useQuery({
    queryKey: ['plan_members', id],
    queryFn: async () => {
      if (!id) return [];
      const data = await sb(supabase
        .from('social_plan_members')
        .select(`*, user:profiles(id, full_name, avatar_url, is_verified, reputation_score, zone:zones(name))`)
        .eq('plan_id', id).order('joined_at'));
      return data ?? [];
    },
    enabled: !!id,
  });

  const { data: requests } = useQuery({
    // Las solicitudes son lo que el creador viene a resolver: tienen que
    // estar frescas al abrir la pantalla, no servidas del caché de hace un
    // minuto.
    staleTime: 0,
    refetchOnMount: 'always',
    queryKey: ['plan_requests', id],
    queryFn: async () => {
      if (!id) return [];
      const data = await sb(supabase
        .from('social_plan_requests')
        .select(`*, user:profiles(id, full_name, avatar_url, is_verified, reputation_score, bio, birth_year, show_age,
                    plans_created_count, plans_joined_count, interests_text, zone:zones(name))`)
        .eq('plan_id', id).eq('status', 'pending').order('created_at'));
      return data ?? [];
    },
    enabled: !!id && plan?.creator_id === user?.id,
  });

  const { data: myRequest } = useQuery({
    queryKey: ['my_plan_request', id],
    queryFn: async () => {
      if (!id || !user) return null;
      const data = await sb(supabase.from('social_plan_requests').select('*')
        .eq('plan_id', id).eq('user_id', user.id).maybeSingle());
      return data;
    },
    enabled: !!id && !!user,
  });

  // Si el plan nació de una promo, el beneficio depende de cuánta gente
  // haya en el grupo AHORA. Es el gancho: sumar uno más mejora el descuento.
  const { data: campaignTiers } = useCampaignTiers(plan?.campaign_id);

  const { isBlocked } = useBlockedIds();
  const { location: myLocation, loading: locating, requestLocation } = useUserLocation();
  const isMember = members?.some((m: any) => m.user_id === user?.id);
  const isCreator = plan?.creator_id === user?.id;

  // Quien no es del plan recibe la lista vacía por RLS, así que el conteo no
  // puede salir de ahí: sale de social_plans.members_count, que el trigger
  // mantiene y no filtra quiénes son.
  const soyDelPlan = Boolean(isMember || isCreator);
  const memberCount = (plan as { members_count?: number } | undefined)?.members_count ?? members?.length ?? 0;
  const isPast = plan?.plan_date ? new Date(plan.plan_date + 'T23:59:59') < new Date() : false;

  const requestJoin = useMutation({
    mutationFn: async () => {
      if (!user || !id) return;
      const { error } = await supabase.from('social_plan_requests').insert({
        plan_id: id, user_id: user.id, message: joinMsg || null,
      });
      // El error se descartaba: si RLS rechazaba la solicitud (por ejemplo
      // porque el creador te bloqueó) el formulario se cerraba como si
      // hubiera funcionado y la solicitud nunca existía.
      if (error) {
        // 42501 = la policy lo rechazó. La causa típica es que el creador te
        // bloqueó, pero el mensaje NO lo dice: enterarte de que te bloquearon
        // es justamente lo que un bloqueo no tiene que revelar.
        if (error.code === '42501') throw new Error('No podés pedir unirte a este plan.');

        // 23514 = los límites de 018_limites_abuso.sql, que ya traen un
        // mensaje escrito para el usuario ("Pediste sumarte a demasiados
        // planes hoy"). Reemplazarlo por uno genérico perdía la única parte
        // útil: qué pasó y cuándo volver a intentar.
        if (error.code === '23514' && error.message) throw new Error(error.message);

        throw new Error('No se pudo enviar la solicitud. Probá de nuevo.');
      }
    },
    onSuccess: () => {
      setShowJoinForm(false);
      setJoinError('');
      void exito();
      queryClient.invalidateQueries({ queryKey: ['my_plan_request', id] });
    },
    onError: (err: any) => setJoinError(err?.message ?? 'No se pudo enviar la solicitud'),
  });

  /**
   * Aceptar / rechazar va por RPC (022_fixes_planes.sql).
   *
   * Antes eran tres requests sueltos sin mirar errores y el cupo se contaba
   * en el cliente: dos aceptaciones a la vez pasaban el máximo, y si el
   * insert del miembro fallaba la solicitud quedaba "aceptada" con la
   * persona afuera. La función bloquea la fila del plan, controla el cupo y
   * hace todo en una transacción; el estado open/full lo mantiene un trigger.
   */
  const handleRequest = useMutation({
    mutationFn: async ({ requestId, accept }: { requestId: string; accept: boolean }) => {
      const { error } = await supabase.rpc(accept ? 'accept_plan_request' : 'reject_plan_request', {
        p_request_id: requestId,
      });
      if (error) {
        // 23514 / 42501 traen un mensaje escrito para la persona.
        if ((error.code === '23514' || error.code === '42501') && error.message) throw new Error(error.message);
        throw new Error(accept ? 'No se pudo aceptar la solicitud. Probá de nuevo.' : 'No se pudo rechazar la solicitud. Probá de nuevo.');
      }
    },
    onMutate: () => setActionError(''),
    onSuccess: () => { void exito(); },
    onError: (err: Error) => {
      void hapticoError();
      setActionError(err.message);
    },
    // También al fallar: si la solicitud ya estaba respondida o el plan se
    // llenó, la lista tiene que reflejarlo.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['plan_requests', id] });
      queryClient.invalidateQueries({ queryKey: ['plan_members', id] });
      queryClient.invalidateQueries({ queryKey: ['plan', id] });
    },
  });

  const cancelPlan = useMutation({
    mutationFn: async () => {
      if (!id) return;
      const { error } = await supabase.from('social_plans').update({ status: 'cancelled' }).eq('id', id);
      if (error) throw new Error('No se pudo cancelar el plan. Probá de nuevo.');
    },
    onMutate: () => setActionError(''),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plan', id] });
      queryClient.invalidateQueries({ queryKey: ['social_plans'] });
      queryClient.invalidateQueries({ queryKey: ['my_created_plans'] });
    },
    onError: (err: Error) => { void hapticoError(); setActionError(err.message); },
  });

  const leavePlan = useMutation({
    mutationFn: async () => {
      if (!id || !user) return;
      const { error } = await supabase.from('social_plan_members').delete().eq('plan_id', id).eq('user_id', user.id);
      if (error) throw new Error('No se pudo salir del plan. Probá de nuevo.');
    },
    onMutate: () => setActionError(''),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plan_members', id] });
      queryClient.invalidateQueries({ queryKey: ['plan', id] });
      queryClient.invalidateQueries({ queryKey: ['my_joined_plans'] });
    },
    onError: (err: Error) => { void hapticoError(); setActionError(err.message); },
  });

  /**
   * "Avisarle a alguien dónde voy".
   *
   * Antes se esperaba la geolocalización (hasta 5 s) y DESPUÉS se hacía
   * window.open: en iPhone eso ya no cuenta como gesto del usuario y la
   * ventana se bloquea sin avisar. navigator.share tiene la misma regla.
   * Ahora todo es sincrónico dentro del toque: la ubicación sale de
   * useUserLocation (que ya la tiene si el permiso estaba dado) y se usa la
   * hoja nativa de compartir; si no existe, se abre WhatsApp en el acto.
   */
  const avisarDondeVoy = () => {
    if (!plan) return;
    setShareError('');

    const locationUrl = myLocation
      ? `https://www.google.com/maps?q=${myLocation.lat},${myLocation.lng}`
      : plan.meeting_point
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(plan.meeting_point)}`
        : '';

    const planDate = new Date(plan.plan_date + 'T00:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
    const texto =
      `🛡️ ¡Hola! Voy a una juntada que organicé por Pintó y te quiero compartir dónde voy a estar por las dudas:\n\n` +
      `📋 Plan: ${plan.title}\n` +
      `📅 Cuándo: ${planDate}${plan.plan_time ? ` a las ${plan.plan_time.slice(0, 5)}` : ''}\n` +
      `📍 Dónde: ${plan.meeting_point || 'Sin punto fijo'}\n` +
      `👥 Con ${memberCount || 1} personas\n\n` +
      `🗺️ ${myLocation ? 'Mi ubicación actual' : 'Punto de encuentro'}: ${locationUrl || 'No disponible'}\n\n` +
      `Si no te aviso que llegué bien, llamame 💛`;

    const abrirWhatsApp = () => {
      const w = window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank');
      if (!w) setShareError('El navegador bloqueó la ventana. Permití ventanas emergentes para Pintó y probá de nuevo.');
    };

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      navigator.share({ text: texto }).catch((err: DOMException) => {
        // Cerrar la hoja no es un error.
        if (err?.name === 'AbortError') return;
        abrirWhatsApp();
      });
      return;
    }
    abrirWhatsApp();
  };

  // `if (!id || isLoading)` giraba para siempre cuando faltaba el id: la
  // query está deshabilitada (enabled: !!id), así que isLoading es false y
  // el spinner no se apagaba nunca. Pasaba al abrir una notificación, porque
  // la navegación dura sin barra final perdía el query string.
  if (isLoading) return <PageSpinner onRetry={() => void refetchPlan()} />;

  // Igual que en el perfil: un error de red o de RLS no es "no existe".
  if (planError) return (
    <QueryState isLoading={false} error={planError} onRetry={() => void refetchPlan()} isRetrying={fetchingPlan}>
      {null}
    </QueryState>
  );

  if (!id || !plan) return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] text-faint px-6 text-center">
      <p className="text-4xl mb-3">🤷</p>
      <p>{!id ? 'No pudimos abrir el plan' : 'Plan no encontrado'}</p>
      <button onClick={() => router.push('/planes')} className="text-brand-500 font-medium mt-3">Ver planes</button>
    </div>
  );

  const statusBadge: Record<string, string> = {
    open: 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300',
    full: 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300',
    closed: 'bg-subtle text-muted',
    cancelled: 'bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300',
  };

  return (
    <div className="max-w-lg mx-auto pb-24" onClickCapture={app.interceptar}>
      <div className="sticky top-0 z-10 flex items-center gap-3 px-4 py-3 glass">
        <button onClick={() => router.back()} aria-label="Volver" className="rounded-full bg-surface/50 min-w-[44px] min-h-[44px] flex items-center justify-center"><ArrowLeft size={20} /></button>
        <h2 className="font-display font-bold truncate">{plan.title}</h2>
      </div>

      <div className="px-4 pt-2 space-y-4">
        {/* Status + Campaign */}
        <div className="flex flex-wrap gap-2">
          <span className={`text-xs font-semibold px-3 py-1 rounded-full ${statusBadge[plan.status]}`}>{plan.status}</span>
          {plan.visibility === 'private' && <span className="text-xs font-semibold px-3 py-1 rounded-full bg-subtle text-muted">🔒 Privado</span>}
          {plan.category && <span className="text-xs font-semibold px-3 py-1 rounded-full bg-brand-50 text-brand-600">{(plan as any).category.emoji} {(plan as any).category.name}</span>}
        </div>

        {/* Campaign link */}
        {plan.campaign && (
          <Link href={`/campana?id=${plan.campaign.id}`} className="block bg-accent-50 rounded-xl p-3 border border-accent-100">
            <p className="text-xs text-accent-600 font-medium">📢 Basado en promo:</p>
            <p className="font-semibold text-sm mt-0.5">{plan.campaign.title}</p>
            <p className="text-xs text-muted">{plan.campaign.business?.name}</p>
          </Link>
        )}

        {/* Cuánto beneficio tiene desbloqueado el grupo tal como está hoy */}
        {/* Con las condiciones de la promo (días y horario): sin ellas el
            grupo podía armar el plan un día en que el descuento no vale. */}
        {campaignTiers && campaignTiers.length > 0 && (
          <OfferLadder
            tiers={campaignTiers}
            partySize={memberCount || 1}
            conditions={plan.campaign ? {
              valid_weekdays: (plan.campaign as { valid_weekdays?: number[] | null }).valid_weekdays,
              valid_from_time: (plan.campaign as { valid_from_time?: string | null }).valid_from_time,
              valid_until_time: (plan.campaign as { valid_until_time?: string | null }).valid_until_time,
              terms: (plan.campaign as { terms?: string | null }).terms,
            } : undefined}
            compact
          />
        )}

        {plan.description && <p className="text-sm text-muted leading-relaxed">{plan.description}</p>}

        {/* Info */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-canvas rounded-xl p-3">
            <div className="flex items-center gap-1 text-xs text-faint mb-0.5"><Calendar size={12} /> Cuándo</div>
            <p className="text-sm font-medium">
              {new Date(plan.plan_date + 'T00:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}
            </p>
            {plan.plan_time && <p className="text-xs text-muted">{plan.plan_time.slice(0, 5)} hs</p>}
          </div>
          <div className="bg-canvas rounded-xl p-3">
            <div className="flex items-center gap-1 text-xs text-faint mb-0.5"><Users size={12} /> Grupo</div>
            <p className="text-sm font-medium">{memberCount} / {plan.max_members}</p>
          </div>
          {plan.meeting_point && (
            <div className="bg-canvas rounded-xl p-3 col-span-2">
              <div className="flex items-center gap-1 text-xs text-faint mb-0.5"><MapPin size={12} /> Punto de encuentro</div>
              <p className="text-sm font-medium">{plan.meeting_point}</p>
            </div>
          )}
        </div>

        {/*
          Invitar. Es lo que hace crecer la app: un plan con lugares libres
          y nadie a quien avisarle no sirve de nada. Va arriba de todo
          porque el momento de invitar es apenas se crea el plan.
        */}
        {plan.visibility === 'public' && memberCount < plan.max_members && (
          <button
            onClick={() => { void tap(); void compartirPlan(plan as never); }}
            className="w-full flex items-center justify-center gap-2 min-h-[48px] py-3 bg-brand-500 text-white font-bold rounded-xl text-sm active:scale-95 transition shadow-md shadow-brand-500/20"
          >
            <Share2 size={16} /> Invitar gente a este plan
          </button>
        )}

        {/* Creator */}
        <div>
          <h3 className="font-semibold text-sm mb-2">Organizador</h3>
          {plan.creator && <ProfileCard profile={plan.creator as any} compact />}
        </div>

        {/*
          Miembros.

          Desde 017_privacidad_social.sql la lista sólo la ve quien es del
          plan: sumarse a algo no es un acto público y `members_select` con
          USING (true) dejaba bajar el grafo social entero sin siquiera tener
          sesión. Para el resto el plan dice cuánta gente va, no quién.
        */}
        <div>
          <h3 className="font-semibold text-sm mb-2">
            Miembros ({memberCount})
          </h3>
          {!soyDelPlan ? (
            <p className="text-xs text-faint bg-canvas rounded-xl px-3 py-2.5">
              🔒 Quiénes van se ve al entrar al plan.
            </p>
          ) : (
          <div className="flex flex-wrap gap-2">
            {members?.map((m: any) => (
              <Link key={m.id} href={`/perfil/ver?id=${m.user_id}`}
                className={`flex items-center gap-1.5 border rounded-full px-3 py-1.5 text-sm ${
                  isBlocked(m.user_id) ? 'bg-canvas border-line-strong opacity-70' : 'bg-surface border-line'
                }`}>
                <AnilloPlus activo={m.user?.is_verified}>
                  <span className="w-6 h-6 rounded-full bg-brand-100 flex items-center justify-center text-[0.55rem] font-bold text-brand-600">
                    {m.user?.full_name?.[0]?.toUpperCase() ?? '?'}
                  </span>
                </AnilloPlus>
                <span className="text-xs font-medium">{m.user?.full_name}</span>
                {m.role === 'creator' && <span className="text-[0.55rem] text-accent-500">👑</span>}
                {/*
                  A la gente bloqueada se le esconden los mensajes, pero NO se
                  la saca de esta lista: saber quién va a la juntada es
                  información de seguridad. Enterarte recién al llegar de que
                  está la persona que bloqueaste es exactamente lo que no
                  puede pasar. Se marca y se decide.
                */}
                {isBlocked(m.user_id) && (
                  <span className="text-[0.55rem] font-semibold text-muted">🚫 bloqueada</span>
                )}
              </Link>
            ))}
          </div>
          )}
        </div>

        {/* Pending requests (creator only) */}
        {isCreator && requests && requests.length > 0 && (
          <div>
            <h3 className="font-semibold text-sm mb-2 text-brand-600">📬 Solicitudes ({requests.length})</h3>
            {plan.max_members && memberCount >= plan.max_members && (
              <p className="text-xs text-muted bg-canvas rounded-xl px-3 py-2 mb-2">
                El plan está completo: para aceptar a alguien más subí el máximo de personas o esperá que se libere un lugar.
              </p>
            )}
            <div className="space-y-3">
              {requests.map((req: any) => {
                // Mientras una respuesta está en vuelo se traban todas: el
                // cupo puede cambiar con la que se está procesando.
                const ocupado = handleRequest.isPending;
                const esta = ocupado && handleRequest.variables?.requestId === req.id;
                return (
                  <div key={req.id}>
                    <ProfileCard profile={req.user} message={req.message} />
                    <div className="flex gap-2 mt-1.5">
                      <button
                        onClick={() => handleRequest.mutate({ requestId: req.id, accept: false })}
                        disabled={ocupado}
                        className="flex-1 min-h-[44px] rounded-xl text-sm font-medium text-red-500 bg-surface border border-line disabled:opacity-50"
                      >
                        {esta && handleRequest.variables?.accept === false ? 'Rechazando...' : 'Rechazar'}
                      </button>
                      <button
                        onClick={() => handleRequest.mutate({ requestId: req.id, accept: true })}
                        disabled={ocupado}
                        className="flex-1 min-h-[44px] rounded-xl text-sm font-semibold text-white bg-green-600 disabled:opacity-50"
                      >
                        {esta && handleRequest.variables?.accept === true ? 'Aceptando...' : 'Aceptar'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {isMember && (
          <div className="bg-gradient-to-br from-green-50 to-emerald-50 rounded-2xl p-4 border border-green-100">
            <h3 className="font-bold text-sm mb-1">🛡️ Juntada segura</h3>
            <p className="text-xs text-muted mb-3">¿Vas a una juntada con gente que no conocés? Mandále tu ubicación a alguien de confianza (tu pareja, un amigo, familiar) para que sepa dónde estás.</p>
            {shareError && <p role="alert" className="text-xs text-red-500 mb-2">{shareError}</p>}
            <button
              onClick={avisarDondeVoy}
              className="w-full flex items-center justify-center gap-2 min-h-[44px] py-2.5 bg-green-500 text-white font-bold rounded-xl text-sm active:scale-95 transition shadow-md"
            >
              📲 Avisarle a alguien dónde voy
            </button>
            {/* La ubicación se pide en un toque aparte: esperarla dentro del
                toque de compartir es lo que hacía que iOS bloqueara todo. */}
            {!myLocation && (
              <button
                onClick={() => void requestLocation()}
                disabled={locating}
                className="w-full min-h-[44px] mt-1 text-xs text-green-700 dark:text-green-300 font-medium disabled:opacity-50"
              >
                {locating ? 'Buscando tu ubicación...' : '📍 Incluir mi ubicación actual en el aviso'}
              </button>
            )}
          </div>
        )}

        {/* v3: Action buttons for members */}
        {isMember && (
          <div className="grid grid-cols-3 gap-2">
            <Link href={`/planes/chat?id=${id}`}
              className="flex flex-col items-center gap-1 p-3 bg-brand-50 rounded-xl text-center active:scale-95 transition">
              <span className="text-xl">💬</span>
              <span className="text-[0.6rem] font-medium text-brand-700">Chat</span>
            </Link>
            <Link href={`/planes/fotos?id=${id}`}
              className="flex flex-col items-center gap-1 p-3 bg-purple-50 rounded-xl text-center active:scale-95 transition">
              <span className="text-xl">📸</span>
              <span className="text-[0.6rem] font-medium text-purple-700">Fotos</span>
            </Link>
            {isPast ? (
              <Link href={`/planes/valorar?id=${id}`}
                className="flex flex-col items-center gap-1 p-3 bg-yellow-50 rounded-xl text-center active:scale-95 transition">
                <span className="text-xl">⭐</span>
                <span className="text-[0.6rem] font-medium text-yellow-700">Valorar</span>
              </Link>
            ) : (
              <div className="flex flex-col items-center gap-1 p-3 bg-canvas rounded-xl text-center opacity-50">
                <span className="text-xl">⭐</span>
                <span className="text-[0.6rem] font-medium text-muted">Valorar</span>
              </div>
            )}
          </div>
        )}

        {/* v3: Repeat plan (creator only) */}
        {isCreator && (
          <Link href={`/planes/crear?repeat=${id}&title=${encodeURIComponent(plan.title)}&desc=${encodeURIComponent(plan.description || '')}&meeting=${encodeURIComponent(plan.meeting_point || '')}&max=${plan.max_members}`}
            className="flex items-center justify-center gap-2 py-2.5 bg-brand-50 text-brand-600 font-medium rounded-xl text-sm border border-brand-100 active:scale-95 transition">
            🔄 Repetir este plan
          </Link>
        )}

        {/* Errores de aceptar/rechazar/cancelar/salir: antes se ignoraban y
            el botón parecía no hacer nada. */}
        {actionError && (
          <p role="alert" className="text-sm text-red-600 bg-red-50 dark:bg-red-500/15 dark:text-red-300 rounded-xl px-3 py-2">
            {actionError}
          </p>
        )}

        {/* v3: Cancel plan (creator only) */}
        {isCreator && plan.status !== 'cancelled' && plan.status !== 'closed' && (
          <button onClick={() => {
            if (!confirm('¿Seguro que querés cancelar este plan? Se notificará a todos los miembros.')) return;
            cancelPlan.mutate();
          }}
            disabled={cancelPlan.isPending}
            className="w-full min-h-[44px] py-2.5 disabled:opacity-50 bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300 font-medium rounded-xl text-sm border border-red-100 active:scale-95 transition">
            {cancelPlan.isPending ? 'Cancelando...' : '❌ Cancelar este plan'}
          </button>
        )}

        {/* v3: Leave plan (members, not creator) */}
        {isMember && !isCreator && (
          <button onClick={() => {
            if (!confirm('¿Seguro que querés salir de este plan?')) return;
            leavePlan.mutate();
          }}
            disabled={leavePlan.isPending}
            className="w-full min-h-[44px] py-2.5 disabled:opacity-50 bg-canvas text-muted font-medium rounded-xl text-sm border border-line-strong active:scale-95 transition">
            {leavePlan.isPending ? 'Saliendo...' : '🚪 Salir del plan'}
          </button>
        )}

        {/* Denunciar el plan, o ir al perfil del organizador para bloquearlo */}
        {user && !isCreator && (
          <div className="flex items-center justify-center gap-4 py-2">
            <Link href={`/reportar?type=plan&id=${id}`} className="text-xs text-faint">
              🚩 Reportar este plan
            </Link>
            {plan.creator_id && (
              <Link href={`/perfil/ver?id=${plan.creator_id}`} className="text-xs text-faint">
                🚫 Bloquear al organizador
              </Link>
            )}
          </div>
        )}
      </div>

      {/* Bottom Action */}
      {!isCreator && plan.status === 'open' && (
        <div className="fixed bottom-16 inset-x-0 p-4 glass border-t border-line">
          <div className="max-w-lg mx-auto">
            {role === 'business' ? (
              <div className="bg-canvas text-muted px-4 py-3 rounded-xl text-center text-sm">
                Solo usuarios pueden participar en planes sociales
              </div>
            ) : isMember ? (
              <div className="bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300 px-4 py-3 rounded-xl text-center text-sm font-medium">
                ✅ Ya sos parte de este plan
              </div>
            ) : myRequest ? (
              <div className={`px-4 py-3 rounded-xl text-center text-sm font-medium ${
                myRequest.status === 'pending' ? 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-300' :
                myRequest.status === 'rejected' ? 'bg-red-50 text-red-500 dark:bg-red-500/15 dark:text-red-300' : 'bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300'
              }`}>
                {myRequest.status === 'pending' && '⏳ Tu solicitud está pendiente'}
                {myRequest.status === 'rejected' && '❌ Tu solicitud fue rechazada'}
                {myRequest.status === 'accepted' && '✅ ¡Fuiste aceptado!'}
              </div>
            ) : showJoinForm ? (
              <div className="space-y-2">
                {joinError && <p className="text-xs text-red-500">{joinError}</p>}
                <input
                  type="text"
                  value={joinMsg}
                  onChange={e => { setJoinMsg(e.target.value); setJoinError(''); }}
                  placeholder="Mensaje para el organizador (opcional)"
                  className="w-full px-4 py-2.5 rounded-xl border border-line-strong text-sm outline-none focus:border-brand-400"
                />
                <button
                  onClick={() => requestJoin.mutate()}
                  disabled={requestJoin.isPending}
                  className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md shadow-brand-500/20"
                >
                  {requestJoin.isPending ? 'Enviando...' : '📩 Enviar solicitud'}
                </button>
              </div>
            ) : (
              <button
                onClick={() => { if (app.pedir('unirte al plan')) return; if (user) setShowJoinForm(true); else router.push('/login'); }}
                className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl shadow-md shadow-brand-500/20"
              >
                <UserPlus size={16} className="inline mr-1" /> Pedir unirme
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function PlanDetallePage() {
  return <Suspense fallback={<PageSpinner />}><PlanDetailInner /></Suspense>;
}
