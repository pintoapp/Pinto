'use client';

import Link from 'next/link';
import { hrefDeApp } from './basePath';

/**
 * "Términos", "Botón de arrepentimiento" y "Botón de baja", siempre a la
 * vista donde se contrata o se maneja una suscripción (Res. 424/2020 y
 * 316/2022 de Defensa del Consumidor piden que estén accesibles y visibles).
 *
 * `duro`: navegación con <a> en vez de <Link>. Hace falta en la portada de
 * instalación, donde la app no está montada: la página nueva tiene que
 * cargarse de cero para que el script de portada.ts la deje ver.
 */
const LINKS = [
  { href: '/terminos', label: 'Términos' },
  { href: '/arrepentimiento', label: 'Botón de arrepentimiento' },
  { href: '/baja', label: 'Botón de baja' },
];

export function LinksLegales({ className = '', duro = false }: { className?: string; duro?: boolean }) {
  return (
    <nav aria-label="Legales" className={`flex items-center justify-center gap-x-4 gap-y-1 flex-wrap ${className}`}>
      {LINKS.map(({ href, label }) => duro ? (
        <a key={href} href={hrefDeApp(href)} className="text-xs text-faint underline min-h-[32px] inline-flex items-center">{label}</a>
      ) : (
        <Link key={href} href={href} className="text-xs text-faint underline min-h-[32px] inline-flex items-center">{label}</Link>
      ))}
    </nav>
  );
}
