import type { ReactNode } from 'react';

/**
 * Anillo dorado alrededor de la foto de alguien con Pintó Plus
 * (profiles.is_verified). Sin Plus no agrega nada: devuelve la foto tal cual,
 * así se puede envolver cualquier avatar sin cambiar su tamaño.
 *
 * `redondeo` es la clase de borde del avatar ("rounded-full",
 * "rounded-2xl"...) para que el anillo siga su forma.
 */
export function AnilloPlus({
  activo,
  redondeo = 'rounded-full',
  className = '',
  children,
}: {
  activo: boolean | null | undefined;
  redondeo?: string;
  className?: string;
  children: ReactNode;
}) {
  if (!activo) return <>{children}</>;
  return (
    <span
      className={`inline-flex shrink-0 p-[2.5px] bg-gradient-to-tr from-amber-500 via-amber-300 to-amber-500 ${redondeo} ${className}`}
      title="Pintó Plus"
    >
      <span className={`flex p-[2px] bg-canvas ${redondeo}`}>{children}</span>
    </span>
  );
}
