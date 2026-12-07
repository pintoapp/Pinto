import type { Metadata, Viewport } from 'next';
import { Inter, Outfit } from 'next/font/google';
import './globals.css';
import { Providers } from '@/components/providers/Providers';
import { BottomNav } from '@/components/layout/BottomNav';
import { SCRIPT_ANTI_PARPADEO } from '@/lib/theme';
import { SCRIPT_PORTADA } from '@/lib/portada';

// Self-hosted: next/font descarga las fuentes en build time y las empaqueta
// en el APK. Sin esto no hay tipografía de marca offline.
const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

const outfit = Outfit({
  subsets: ['latin'],
  weight: ['500', '600', '700', '800'],
  variable: '--font-outfit',
  display: 'swap',
});

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata: Metadata = {
  title: 'Pintó – Descubrí qué hacer hoy en Catamarca',
  description: 'Promos, planes con amigos, lo que ofrece cada lugar y chat con los negocios de tu ciudad. Pintó es la app de activación local de San Fernando del Valle de Catamarca.',
  applicationName: 'Pintó',
  // Archivo generado por scripts/manifest.mjs (ver ahí por qué no app/manifest.ts).
  manifest: `${BASE}/manifest.webmanifest`,
  // iPhone: sin esto, "Agregar a inicio" abre la app con la barra de Safari
  // y con una captura de pantalla como ícono.
  appleWebApp: { capable: true, title: 'Pintó', statusBarStyle: 'default' },
  icons: {
    icon: [{ url: `${BASE}/favicon.png`, sizes: '32x32', type: 'image/png' }],
    apple: [{ url: `${BASE}/icons/apple-touch-icon.png`, sizes: '180x180' }],
  },
  formatDetection: { telephone: false },
  openGraph: {
    title: 'Pintó',
    description: 'Qué hacer hoy cerca tuyo: promos, planes y negocios de tu ciudad.',
    images: [{ url: `${BASE}/icons/icon-512.png`, width: 512, height: 512 }],
    locale: 'es_AR',
    type: 'website',
  },
  other: { 'mobile-web-app-capable': 'yes' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Sin bloquear el zoom: es una barrera de accesibilidad (WCAG 1.4.4). El
  // auto-zoom de iOS al enfocar un input se evita con 16 px en globals.css.
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  // La barra de estado de Android acompaña el tema en vez de quedar de un
  // color que no pega con ninguno de los dos.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F9FAFB' },
    { media: '(prefers-color-scheme: dark)', color: '#0B0F14' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-AR" className={`${inter.variable} ${outfit.variable}`}>
      <body className="font-sans bg-canvas text-ink antialiased">
        {/*
          Antes de que React hidrate: si no, la app pinta en claro y recién
          después se pone oscura. Un fogonazo blanco en cada arranque, que
          de noche encandila.
        */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_ANTI_PARPADEO }} />
        {/* En el navegador del celular solo se ve la portada de instalación (lib/portada.ts). */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_PORTADA }} />
        <Providers>
          <div id="app">
            <main className="min-h-[100dvh]">
              {children}
            </main>
            <BottomNav />
          </div>
        </Providers>
      </body>
    </html>
  );
}
