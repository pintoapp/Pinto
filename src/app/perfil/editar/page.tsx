'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Camera, Loader2 } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { moderateAll } from '@/lib/moderation';
import { sb } from '@/lib/sb';
import { PageSpinner } from '@/components/shared/PageSpinner';
import { CamaraCaptura } from '@/components/media/CamaraCaptura';
import { prepareImage } from '@/components/business/kit';

export default function EditarPerfilPage() {
  const { user, profile, refreshProfile, loading: authLoading } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [camara, setCamara] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [form, setForm] = useState({
    full_name: '', bio: '', birth_year: '', show_age: false,
    gender: '', zone_id: '', interests_text: '',
  });

  const { data: zones } = useQuery({
    queryKey: ['zones'],
    queryFn: async () => {
      const data = await sb(supabase.from('zones').select('*').eq('is_active', true).order('name'));
      return data ?? [];
    },
  });

  const { data: allInterests } = useQuery({
    queryKey: ['interests'],
    queryFn: async () => {
      const data = await sb(supabase.from('user_interests').select('*').order('sort_order'));
      return data ?? [];
    },
  });

  const { data: myInterests } = useQuery({
    queryKey: ['my_interests', user?.id],
    queryFn: async () => {
      if (!user) return [];
      const data = await sb(supabase.from('user_interest_links').select('interest_id').eq('user_id', user.id));
      return (data ?? []).map((i: any) => i.interest_id);
    },
    enabled: !!user,
  });

  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);

  // El formulario se carga UNA vez por perfil. Antes el efecto dependía de
  // [profile] y cualquier refreshProfile() —por ejemplo después de subir la
  // foto— pisaba lo que el usuario venía escribiendo: cambiabas la bio,
  // cambiabas la foto, y la bio volvía a la de antes.
  const formCargadoPara = useRef<string | null>(null);
  useEffect(() => {
    if (profile && formCargadoPara.current !== profile.id) {
      formCargadoPara.current = profile.id;
      setForm({
        full_name: profile.full_name || '',
        bio: profile.bio || '',
        birth_year: profile.birth_year?.toString() || '',
        show_age: profile.show_age,
        gender: profile.gender || '',
        zone_id: profile.zone_id || '',
        interests_text: profile.interests_text || '',
      });
      if (profile.avatar_url) setAvatarPreview(profile.avatar_url);
    }
  }, [profile]);

  // Lo mismo con los intereses: se toman de la base una sola vez, no en cada refetch.
  const interesesCargados = useRef(false);
  useEffect(() => {
    if (myInterests && !interesesCargados.current) {
      interesesCargados.current = true;
      setSelectedInterests(myInterests);
    }
  }, [myInterests]);

  const toggleInterest = (id: string) => {
    setSelectedInterests(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  // Photo upload
  const handlePhotoChange = async (file: File) => {
    if (!file || !user) return;

    // Preview
    const reader = new FileReader();
    reader.onload = (ev) => setAvatarPreview(ev.target?.result as string);
    reader.readAsDataURL(file);

    setUploadingPhoto(true);
    try {
      // Se achica antes de subir (lado mayor 1600 px, JPEG 0,82): el avatar
      // se subía tal cual, y una foto de celular de 4-12 MB pasaba el tope
      // de 5 MB del bucket o tardaba una eternidad en bajar en cada lista.
      const blob = await prepareImage(file, { maxSide: 1600, quality: 0.82 });
      // Límite de tamaño: el bucket rechaza >5 MB y sin este chequeo el
      // usuario solo veía un error críptico de Storage.
      if (blob.size > 5 * 1024 * 1024) {
        throw new Error('La foto no puede superar los 5 MB');
      }

      const ext = 'jpg';
      // La ruta ahora arranca con el id del usuario. Antes era
      // `avatars/<uid>.<ext>` y las policies de Storage solo miraban el
      // bucket, así que CUALQUIER usuario autenticado podía sobrescribir o
      // borrar el avatar de cualquier otro. Con `<uid>/avatar.<ext>` la
      // policy avatars_*_own compara la carpeta contra auth.uid().
      const filePath = `${user.id}/avatar.${ext}`;

      const { error: uploadErr } = await supabase.storage
        .from('avatars')
        .upload(filePath, blob, { upsert: true, contentType: 'image/jpeg' });

      if (uploadErr) throw uploadErr;

      // Cache-buster: el nombre del archivo es siempre el mismo, así que sin
      // esto el CDN seguía sirviendo el avatar viejo.
      const { data: { publicUrl } } = supabase.storage.from('avatars').getPublicUrl(filePath);
      const versionedUrl = `${publicUrl}?v=${Date.now()}`;

      // Si esto fallaba, la foto quedaba subida pero el perfil seguía
      // apuntando a la vieja, sin ningún aviso.
      const { error: avatarErr } = await supabase.from('profiles').update({ avatar_url: versionedUrl }).eq('id', user.id);
      if (avatarErr) throw avatarErr;
      await refreshProfile();
    } catch (err: any) {
      setError(`Error al subir foto: ${err.message}`);
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setLoading(true); setError(''); setSuccess(false);

    try {
      // El bio, el nombre y los intereses no pasaban por ninguna moderación:
      // el filtro solo corría al crear un plan.
      const check = moderateAll(form.full_name, form.bio, form.interests_text);
      if (!check.ok) throw new Error(check.reason);

      const { error: updateErr } = await supabase.from('profiles').update({
        full_name: form.full_name,
        bio: form.bio || null,
        birth_year: form.birth_year ? parseInt(form.birth_year) : null,
        show_age: form.show_age,
        gender: form.gender || null,
        zone_id: form.zone_id || null,
        interests_text: form.interests_text || null,
        updated_at: new Date().toISOString(),
      }).eq('id', user.id);

      if (updateErr) throw updateErr;

      // Intereses: se borra sólo lo que se sacó y se agrega sólo lo nuevo.
      // Antes era "borrar todo + insertar todo" sin mirar errores: si el
      // insert fallaba, el usuario se quedaba sin intereses y veía "Perfil
      // actualizado" igual.
      const antes = new Set(myInterests ?? []);
      const ahora = new Set(selectedInterests);
      const quitados = Array.from(antes).filter(iid => !ahora.has(iid));
      const agregados = Array.from(ahora).filter(iid => !antes.has(iid));

      if (agregados.length) {
        const { error: insErr } = await supabase.from('user_interest_links').upsert(
          agregados.map(iid => ({ user_id: user.id, interest_id: iid })),
          { onConflict: 'user_id,interest_id', ignoreDuplicates: true },
        );
        if (insErr) throw new Error(`No se pudieron guardar tus intereses: ${insErr.message}`);
      }
      if (quitados.length) {
        const { error: delErr } = await supabase.from('user_interest_links')
          .delete().eq('user_id', user.id).in('interest_id', quitados);
        if (delErr) throw new Error(`No se pudieron actualizar tus intereses: ${delErr.message}`);
      }

      await refreshProfile();
      queryClient.invalidateQueries({ queryKey: ['my_interests'] });
      queryClient.invalidateQueries({ queryKey: ['my_interests_display'] });
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: any) {
      setError(err.message || 'Error al guardar');
    } finally {
      setLoading(false);
    }
  };

  const inputClass = "w-full px-4 py-3 rounded-xl border border-line-strong bg-surface focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none transition text-sm";

  if (authLoading) return <PageSpinner />;
  if (!user) return (
    <div className="max-w-lg mx-auto flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <p className="text-muted mb-3">Iniciá sesión para editar tu perfil</p>
      <Link href="/login" className="min-h-[44px] inline-flex items-center text-brand-500 font-medium">Iniciar sesión</Link>
    </div>
  );

  return (
    <div className="max-w-lg mx-auto pb-8">
      <header className="flex items-center gap-3 px-4 pt-6 pb-4">
        <button onClick={() => (window.history.length > 1 ? router.back() : router.push('/perfil'))} aria-label="Volver" className="-m-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-faint"><ArrowLeft size={20} /></button>
        <h1 className="text-lg font-display font-bold">✏️ Editar perfil</h1>
      </header>

      <form onSubmit={handleSubmit} className="px-4 space-y-4">
        {error && <div role="alert" className="bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300 text-sm px-4 py-3 rounded-xl border border-red-100">⚠️ {error}</div>}
        {success && <div role="status" className="bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300 text-sm px-4 py-3 rounded-xl border border-green-100">✅ Perfil actualizado</div>}

        {/* Avatar Upload */}
        <div className="flex flex-col items-center pb-2">
          <button
            type="button"
            onClick={() => setCamara(true)}
            disabled={uploadingPhoto}
            className="relative cursor-pointer group"
            aria-label="Cambiar foto de perfil"
          >
            <div className="w-24 h-24 rounded-2xl bg-brand-100 flex items-center justify-center text-3xl font-bold text-brand-600 overflow-hidden shadow-lg">
              {avatarPreview ? (
                <img src={avatarPreview} alt="avatar" className="w-full h-full object-cover" />
              ) : (
                <span>😎</span>
              )}
            </div>
            <div className="absolute inset-0 rounded-2xl bg-black/30 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
              {uploadingPhoto ? <Loader2 size={24} className="text-white animate-spin" /> : <Camera size={24} className="text-white" />}
            </div>
          </button>
          <CamaraCaptura
            open={camara}
            onClose={() => setCamara(false)}
            onCapture={(file) => { void handlePhotoChange(file); }}
            facing="user"
            title="Foto de perfil"
          />
          <p className="text-xs text-faint mt-2" aria-live="polite">{uploadingPhoto ? '📸 Subiendo...' : 'Tocá para cambiar foto'}</p>
        </div>

        <div>
          <label htmlFor="ed-nombre" className="block text-sm font-medium text-ink-soft mb-1">👤 Nombre</label>
          <input id="ed-nombre" type="text" autoComplete="name" value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })} className={inputClass} />
        </div>

        <div>
          <label htmlFor="ed-bio" className="block text-sm font-medium text-ink-soft mb-1">📝 Bio</label>
          <textarea id="ed-bio" value={form.bio} onChange={e => setForm({ ...form, bio: e.target.value })} className={inputClass} rows={3} placeholder="Contá algo de vos..." />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="ed-nacimiento" className="block text-sm font-medium text-ink-soft mb-1">🎂 Año de nacimiento</label>
            <input id="ed-nacimiento" type="number" inputMode="numeric" value={form.birth_year} onChange={e => setForm({ ...form, birth_year: e.target.value })} className={inputClass} placeholder="1995" min="1940" max="2010" />
          </div>
          <div>
            <label htmlFor="ed-genero" className="block text-sm font-medium text-ink-soft mb-1">⚡ Género</label>
            <select id="ed-genero" value={form.gender} onChange={e => setForm({ ...form, gender: e.target.value })} className={inputClass}>
              <option value="">Prefiero no decir</option>
              <option value="male">Masculino</option>
              <option value="female">Femenino</option>
              <option value="non_binary">No binario</option>
              <option value="other">Otro</option>
            </select>
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.show_age} onChange={e => setForm({ ...form, show_age: e.target.checked })} className="rounded border-line-strong" />
          👁️ Mostrar rango de edad en mi perfil
        </label>

        <div>
          <label htmlFor="ed-zona" className="block text-sm font-medium text-ink-soft mb-1">📍 Zona / barrio</label>
          <select id="ed-zona" value={form.zone_id} onChange={e => setForm({ ...form, zone_id: e.target.value })} className={inputClass}>
            <option value="">Sin especificar</option>
            {zones?.map((z: any) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </div>

        <div>
          <label htmlFor="ed-intereses-texto" className="block text-sm font-medium text-ink-soft mb-1">💬 Sobre mis intereses</label>
          <input id="ed-intereses-texto" type="text" value={form.interests_text} onChange={e => setForm({ ...form, interests_text: e.target.value })} className={inputClass} placeholder="Me gusta el fútbol, las birras y el trekking" />
        </div>

        {/* Interests selector */}
        <div role="group" aria-labelledby="ed-intereses">
          <p id="ed-intereses" className="block text-sm font-medium text-ink-soft mb-2">🎯 Intereses</p>
          <div className="flex flex-wrap gap-2">
            {allInterests?.map((i: any) => (
              <button key={i.id} type="button" onClick={() => toggleInterest(i.id)}
                aria-pressed={selectedInterests.includes(i.id)}
                className={`text-xs px-3 py-2.5 min-h-[36px] rounded-full border transition ${
                  selectedInterests.includes(i.id) ? 'bg-brand-500 text-white border-brand-500' : 'bg-surface text-muted border-line-strong'
                }`}>
                {i.icon} {i.name}
              </button>
            ))}
          </div>
        </div>

        {/* La verificación de identidad manual ("Solicitar verificación")
            se sacó del producto: la insignia ahora viene con Pintó Plus. */}
        {profile?.is_verified ? (
          <div className="bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300 px-4 py-3 rounded-2xl text-sm font-medium border border-green-100 dark:border-green-500/20">
            ✅ Verificado — sos Pintó Plus
          </div>
        ) : (
          <Link
            href="/plus/"
            className="flex items-center justify-between gap-3 px-4 py-3 min-h-[44px] rounded-2xl border border-brand-200 bg-brand-50 text-brand-600 text-sm font-medium"
          >
            <span>✨ Conseguí la insignia de verificado con Pintó Plus</span>
            <span aria-hidden>→</span>
          </Link>
        )}

        <button type="submit" disabled={loading}
          className="w-full py-3 bg-brand-500 text-white font-semibold rounded-xl disabled:opacity-50 shadow-md shadow-brand-500/20 active:scale-[0.98] transition">
          {loading ? '⏳ Guardando...' : '💾 Guardar cambios'}
        </button>
      </form>

      <div className="mt-8 pt-6 border-t border-line text-center space-y-3">
        {/* <a href> hacía una navegación dura contra el servidor local de
            Capacitor, que con trailingSlash no resuelve "/perfil/eliminar"
            sin la barra final: la pantalla quedaba colgada. <Link> hace
            routing del lado del cliente y no pide nada al servidor. */}
        <Link href="/actualizar-clave" className="block text-sm text-brand-500 font-medium hover:text-brand-600">
          🔒 Cambiar contraseña
        </Link>
        <Link href="/perfil/eliminar" className="block text-xs text-red-400 hover:text-red-500">
          Eliminar mi cuenta
        </Link>
      </div>
    </div>
  );
}
