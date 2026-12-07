'use client';

import { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageSpinner } from '@/components/shared/PageSpinner';

/**
 * Dirección vieja de la ficha del negocio.
 *
 * La página pública del negocio ahora es /local (perfil, publicaciones,
 * catálogo y promos). Esta ruta queda para que los links ya compartidos por
 * WhatsApp sigan llevando a algún lado.
 */
function Redirigir() {
  const router = useRouter();
  const params = useSearchParams();

  useEffect(() => {
    const slug = params.get('slug');
    const id = params.get('id');
    const q = slug ? `slug=${encodeURIComponent(slug)}` : id ? `id=${encodeURIComponent(id)}` : '';
    router.replace(q ? `/local/?${q}` : '/explorar/');
  }, [params, router]);

  return <PageSpinner />;
}

export default function NegocioDetalleViejo() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <Redirigir />
    </Suspense>
  );
}
