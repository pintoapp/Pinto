'use client';

import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery } from '@tanstack/react-query';
import { LogOut, Shield, Store, Edit, MapPin, Star, Users, ChevronRight, Megaphone, MessageCircle, Settings } from 'lucide-react';
import Link from 'next/link';
import type { UserInterest } from '@/types/database';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { SelectorTema } from '@/components/shared/SelectorTema';
import { LinksLegales } from '@/components/shared/LinksLegales';
import { PushCard } from '@/components/pwa/PushCard';
import { AnilloPlus } from '@/components/plus/AnilloPlus';
import { usePlusProgram, useMyPlusSummary, ahorroDelMes } from '@/lib/plus';
import { formatMoney } from '@/lib/money';

function getAge(birthYear: number | null): string | null {
  if (!birthYear) return null;
  const age = new Date().getFullYear() - birthYear;
  // Sin esta rama, alguien de 15 aparecía como "18-25". Para menores no se
  // muestra rango: la app no expone la edad de menores en ningún lado.
  if (age < 18) return null;
  if (age <= 25) return '18-25';
  if (age <= 35) return '26-35';
  if (age <= 45) return '36-45';
  return '45+';
}

function getRepLabel(score: number): { label: string; color: string; emoji: string } {
  if (score >= 80) return { label: 'Muy confiable', color: 'text-green-600 bg-green-50', emoji: '🌟' };
  if (score >= 60) return { label: 'Confiable', color: 'text-blue-600 bg-blue-50', emoji: '⭐' };
  if (score >= 40) return { label: 'En camino', color: 'text-yellow-600 bg-yellow-50', emoji: '🚀' };
  return { label: 'Nuevo', color: 'text-muted bg-subtle', emoji: '🆕' };
}

// ─── USER PROFILE ───
function UserProfile() {
  const { user, profile, role, signOut } = useAuth();
  const router = useRouter();

  const { data: interests } = useQuery({
    queryKey: ['my_interests_display', user?.id],
    queryFn: async () => {
      if (!user) return [];
      const data = await sb(supabase.from('user_interest_links').select('interest:user_interests(*)').eq('user_id', user.id));
      return (data ?? []).map((r: any) => r.interest) as UserInterest[];
    },
    enabled: !!user,
  });

  const ageRange = profile?.show_age ? getAge(profile.birth_year) : null;
  const rep = getRepLabel(profile?.reputation_score ?? 50);

  // Pintó Plus (030): al Plus se le muestra cuánto ahorró este mes; al resto,
  // una entrada discreta cuando el club ya arrancó.
  const esPlus = !!profile?.is_verified;
  const { data: plusProgram } = usePlusProgram();
  const { data: plusSummary } = useMyPlusSummary(esPlus);
  const ahorroPlus = ahorroDelMes(plusSummary);

  return (
    <div className="max-w-lg mx-auto pb-6">
      <header className="px-4 pt-6 pb-4">
        <div className="flex items-start gap-4">
          <AnilloPlus activo={esPlus} redondeo="rounded-2xl">
            <div className="w-20 h-20 rounded-2xl bg-brand-100 flex items-center justify-center text-2xl font-bold text-brand-600 shadow-lg shadow-brand-500/10 shrink-0">
              {profile?.avatar_url ? (
                <img src={profile.avatar_url} alt="" className="w-full h-full rounded-2xl object-cover" />
              ) : (
                <span className="text-3xl">😎</span>
              )}
            </div>
          </AnilloPlus>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-display font-bold truncate">{profile?.full_name || 'Usuario'}</h1>
              <Link href="/perfil/editar" aria-label="Editar perfil" className="-m-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><Edit size={14} /></Link>
            </div>
            <p className="text-xs text-muted">{user!.email}</p>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-brand-50 text-brand-600">🧑 Usuario</span>
              {esPlus && <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">⭐ Plus · Verificado</span>}
              {ageRange && <span className="text-xs text-faint">{ageRange}</span>}
              {(profile?.zone as any)?.name && (
                <span className="flex items-center gap-0.5 text-xs text-faint"><MapPin size={10} /> {(profile?.zone as any)?.name}</span>
              )}
            </div>
          </div>
        </div>
        {profile?.bio && <p className="text-sm text-muted mt-3 leading-relaxed">{profile.bio}</p>}
      </header>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3 px-4 pb-4">
        <div className="bg-surface rounded-2xl border border-line p-3 text-center shadow-sm">
          <p className="text-xl">{rep.emoji}</p>
          <p className="text-lg font-black">{profile?.reputation_score ?? 50}</p>
          <p className={`text-[0.7rem] font-bold px-1.5 py-0.5 rounded-full mx-auto w-fit ${rep.color}`}>{rep.label}</p>
        </div>
        <div className="bg-surface rounded-2xl border border-line p-3 text-center shadow-sm">
          <p className="text-xl">🎯</p>
          <p className="text-lg font-black">{profile?.plans_created_count ?? 0}</p>
          <p className="text-[0.7rem] text-faint font-bold">Creados</p>
        </div>
        <div className="bg-surface rounded-2xl border border-line p-3 text-center shadow-sm">
          <p className="text-xl">🤝</p>
          <p className="text-lg font-black">{profile?.plans_joined_count ?? 0}</p>
          <p className="text-[0.7rem] text-faint font-bold">Unidos</p>
        </div>
      </div>

      {/* Interests */}
      {interests && interests.length > 0 && (
        <div className="px-4 pb-4">
          <div className="flex flex-wrap gap-1.5">
            {interests.map((i: any) => (
              <span key={i.id} className="text-xs px-2.5 py-1 rounded-full bg-brand-50 text-brand-600 font-medium">
                {i.icon} {i.name}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Avisos push: desde acá se activan con contexto (planes, respuestas). */}
      <div className="px-4 pb-4 empty:hidden">
        <PushCard />
      </div>

      {/* Menu */}
      <div className="px-4 space-y-2">
        <Link href="/perfil/editar" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">✏️</span>
          <span className="font-medium text-sm">Editar perfil</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/pedidos" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">🛍️</span>
          <span className="font-medium text-sm">Mis pedidos y reservas</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/reservas" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">🎫</span>
          <span className="font-medium text-sm">Promos que reservé</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        {esPlus ? (
          <Link href="/plus" className="flex items-center gap-3 p-4 rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10 shadow-sm">
            <span className="text-xl">⭐</span>
            <div>
              <span className="font-medium text-sm block text-amber-900 dark:text-amber-200">
                {plusSummary ? `Este mes ahorraste ${formatMoney(ahorroPlus)} con Plus` : 'Pintó Plus'}
              </span>
              <span className="text-[0.6rem] text-amber-800/80 dark:text-amber-300/80">Tu tarjeta Plus y tus beneficios</span>
            </div>
            <ChevronRight size={16} className="ml-auto text-amber-700/60" />
          </Link>
        ) : (
          <Link href="/plus" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
            <span className="text-xl">⭐</span>
            <div>
              <span className="font-medium text-sm block">Pintó Plus: salí más, pagá menos</span>
              <span className="text-[0.6rem] text-faint">
                {plusProgram && !plusProgram.launched
                  ? 'Muy pronto: beneficios en locales. Anotate y te avisamos'
                  : 'Beneficios en locales, promos antes que nadie y sellos dobles'}
              </span>
            </div>
            <ChevronRight size={16} className="ml-auto text-faint" />
          </Link>
        )}
        <Link href="/favoritos" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">❤️</span>
          <span className="font-medium text-sm">Favoritos</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/fidelidad" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">🎯</span>
          <span className="font-medium text-sm">Mis tarjetas de fidelidad</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/mensajes" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">💬</span>
          <span className="font-medium text-sm">Mis mensajes</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/feed" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">📣</span>
          <span className="font-medium text-sm">Actividad</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        {role === 'admin' && (
          <Link href="/admin" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
            <Shield size={20} className="text-red-500" />
            <span className="font-medium text-sm">Panel de admin</span>
            <ChevronRight size={16} className="ml-auto text-faint" />
          </Link>
        )}

        <Link href="/perfil/bloqueados" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">🚫</span>
          <div>
            <span className="font-medium text-sm block">Bloqueados</span>
            <span className="text-[0.6rem] text-faint">Quiénes no te pueden contactar</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>

        <SelectorTema />
        <button onClick={async () => { await signOut(); router.push('/'); }}
          className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm w-full text-left">
          <span className="text-xl">👋</span>
          <span className="font-medium text-sm text-muted">Cerrar sesión</span>
        </button>
      </div>

      <LegalLinks />
    </div>
  );
}

/**
 * Enlaces legales. Las páginas /privacidad y /seguridad-infantil existían
 * pero no estaban enlazadas desde ningún lado de la app: eran rutas muertas.
 * Play pide que la política de privacidad sea accesible desde dentro de la
 * app, y para apps sociales también los estándares de seguridad infantil.
 */
function LegalLinks() {
  return (
    <div className="px-4 pt-8 pb-4 text-center space-y-2">
      <div className="flex items-center justify-center gap-4 flex-wrap">
        <Link href="/privacidad" className="text-xs text-faint underline">Política de privacidad</Link>
        <Link href="/seguridad-infantil" className="text-xs text-faint underline">Seguridad infantil</Link>
      </div>
      <LinksLegales />
      <Link href="/perfil/eliminar" className="block text-xs text-red-400">Eliminar mi cuenta</Link>
      <p className="text-[0.6rem] text-faint pt-2">Pintó · Catamarca, Argentina</p>
      {/* Sirve para saber qué build está corriendo sin tener que adivinar */}
      <Link href="/diagnostico" className="block text-[0.7rem] text-faint font-mono underline">
        build {process.env.NEXT_PUBLIC_BUILD_ID} · {process.env.NEXT_PUBLIC_BUILD_DATE}
      </Link>
    </div>
  );
}

// ─── BUSINESS PROFILE ───
function BusinessProfile() {
  const { user, profile, signOut } = useAuth();
  const router = useRouter();

  return (
    <div className="max-w-lg mx-auto pb-6">
      <header className="px-4 pt-6 pb-4">
        <div className="flex items-start gap-4">
          <div className="w-16 h-16 rounded-2xl bg-accent-100 flex items-center justify-center text-2xl shadow-md shrink-0">
            🏪
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg font-display font-bold truncate">{profile?.full_name || 'Mi Negocio'}</h1>
            <p className="text-xs text-muted">{user!.email}</p>
            <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-0.5 rounded-full bg-accent-50 text-accent-600 mt-1">
              💼 Cuenta Comercial
            </span>
          </div>
        </div>
      </header>

      <div className="px-4 pb-4 empty:hidden">
        <PushCard />
      </div>

      <div className="px-4 space-y-2">
        <Link href="/negocio" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">📊</span>
          <div>
            <span className="font-medium text-sm block">Panel de control</span>
            <span className="text-[0.6rem] text-faint">Métricas, reservas y finanzas</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/negocio/campanas" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">📢</span>
          <div>
            <span className="font-medium text-sm block">Mis promos</span>
            <span className="text-[0.6rem] text-faint">Crear y gestionar campañas</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/negocio/mensajes" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">💬</span>
          <div>
            <span className="font-medium text-sm block">Mensajes</span>
            <span className="text-[0.6rem] text-faint">Consultas de clientes</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/negocio/fidelidad" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">🎯</span>
          <div>
            <span className="font-medium text-sm block">Fidelidad</span>
            <span className="text-[0.6rem] text-faint">Programa de fidelidad</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>
        <Link href="/perfil/editar" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">⚙️</span>
          <span className="font-medium text-sm">Configuración de cuenta</span>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>

        <Link href="/perfil/bloqueados" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">🚫</span>
          <div>
            <span className="font-medium text-sm block">Bloqueados</span>
            <span className="text-[0.6rem] text-faint">Quiénes no te pueden contactar</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>

        <SelectorTema />

        <Link href="/negocio/checkin" className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-line shadow-sm">
          <span className="text-xl">📷</span>
          <div>
            <span className="font-medium text-sm block">Validar reservas</span>
            <span className="text-[0.6rem] text-faint">Escanear el QR del cliente</span>
          </div>
          <ChevronRight size={16} className="ml-auto text-faint" />
        </Link>

        <div className="pt-2" />
        <button onClick={async () => { await signOut(); router.push('/'); }}
          className="flex items-center gap-3 p-4 bg-surface rounded-xl border border-red-100 shadow-sm w-full text-left">
          <span className="text-xl">👋</span>
          <span className="font-medium text-sm text-red-500">Cerrar sesión</span>
        </button>
      </div>

      <LegalLinks />
    </div>
  );
}

// ─── MAIN ───
export default function PerfilPage() {
  const { user, role, loading } = useAuth();

  if (loading) return <PageSpinner />;

  if (!user) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-6xl mb-4">🙈</p>
      <h2 className="text-lg font-display font-bold mb-1">¡Hola! 👋</h2>
      <p className="text-muted text-sm mb-6">Iniciá sesión para ver tu perfil y sumarte a planes</p>
      <div className="flex gap-3">
        <Link href="/login" className="px-6 py-2.5 bg-brand-500 text-white rounded-xl font-medium shadow-md">🚀 Entrar</Link>
        <Link href="/registro" className="px-6 py-2.5 border border-line-strong rounded-xl font-medium text-muted">Registrarse</Link>
      </div>
    </div>
  );

  return role === 'business' ? <BusinessProfile /> : <UserProfile />;
}
