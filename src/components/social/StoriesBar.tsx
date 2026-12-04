'use client';

import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { sb } from '@/lib/sb';
import { tap } from '@/lib/haptics';
import { LogoNegocio } from './PostCard';
import { StoryViewer, type StoryGroup } from './StoryViewer';

/**
 * Barra de historias de la portada.
 *
 * El anillo de color (marca → acento) dice "hay algo nuevo"; gris, "ya lo
 * viste". El orden lo decide stories_bar(): primero los negocios que seguís
 * y, dentro de esos, los que tienen algo sin ver.
 *
 * Sin historias vigentes la barra no se dibuja: un carrusel vacío arriba de
 * todo es ruido, y el feed de abajo ya invita a seguir negocios.
 */
export function StoriesBar() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const key = ['stories_bar', user?.id ?? 'anon'];

  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => ((await sb(supabase.rpc('stories_bar', { p_limit: 30 }))) ?? []) as StoryGroup[],
    // Las historias duran 24 h: refrescar cada minuto es más que suficiente.
    staleTime: 60_000,
  });

  // Se congela la lista al abrir: si la barra se reordena mientras mirás
  // (porque marcaste algo como visto), el visor saltaría a otro negocio.
  const [visor, setVisor] = useState<{ grupos: StoryGroup[]; inicio: number } | null>(null);

  const onSeen = useCallback((storyId: string, businessId: string) => {
    qc.setQueryData<StoryGroup[]>(key, old => old?.map(g => {
      if (g.business_id !== businessId) return g;
      const stories = g.stories.map(s => (s.id === storyId ? { ...s, seen: true } : s));
      return { ...g, stories, all_seen: stories.every(s => s.seen) };
    }));
    // `key` se arma en cada render pero su contenido solo cambia con el usuario.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, user?.id]);

  if (isLoading) {
    return (
      <div className="flex gap-3 px-4 pb-3 overflow-hidden" aria-busy="true">
        <span className="sr-only">Cargando historias…</span>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex flex-col items-center gap-1.5 shrink-0">
            <div className="skeleton w-[66px] h-[66px] rounded-full" />
            <div className="skeleton h-2.5 w-12" />
          </div>
        ))}
      </div>
    );
  }

  if (!data?.length) return null;

  return (
    <>
      <div className="flex gap-3 px-4 pb-3 overflow-x-auto no-scrollbar" role="list" aria-label="Historias de negocios">
        {data.map((g, i) => (
          <button
            key={g.business_id}
            role="listitem"
            onClick={() => { void tap(); setVisor({ grupos: data, inicio: i }); }}
            aria-label={`Ver historias de ${g.name}${g.all_seen ? '' : ' (nuevas)'}`}
            className="flex flex-col items-center gap-1 shrink-0 w-[72px] active:scale-95 transition"
          >
            <span
              className={`rounded-full p-[2.5px] ${g.all_seen
                ? 'bg-line-strong'
                : 'bg-gradient-to-tr from-brand-500 via-brand-400 to-accent-500'}`}
            >
              <span className="block rounded-full p-[2px] bg-canvas">
                <LogoNegocio url={g.logo_url} nombre={g.name} size={58} />
              </span>
            </span>
            <span className={`text-[0.7rem] w-full truncate text-center ${g.all_seen ? 'text-muted' : 'text-ink font-medium'}`}>
              {g.name}
            </span>
          </button>
        ))}
      </div>

      {visor && (
        <StoryViewer
          grupos={visor.grupos}
          inicio={visor.inicio}
          onClose={() => setVisor(null)}
          onSeen={onSeen}
        />
      )}
    </>
  );
}
