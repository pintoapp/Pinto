# Pintó — la ciudad en una app

> "Encontrá qué hacer hoy cerca tuyo: promos, planes, pedidos y los negocios
> de tu ciudad, sin saltar entre Instagram y WhatsApp."

**Para las personas**: descubrir promos, armar planes con amigos (el
descuento crece con el grupo), seguir a los negocios, ver sus historias,
pedir y pagar desde la app, chatear con el local.

**Para los negocios**: su vidriera (publicaciones, historias, carta), los
pedidos pagados en vivo, el chat con clientes con respuestas rápidas y
automáticas, promos condicionadas, check-in por QR, fidelidad y métricas.
Todo en el teléfono.

**Para Pintó**: comisión automática en cada venta, mensualidad de los
negocios (pagan para aparecer) y Pintó Plus. Ver [docs/PAGOS.md](docs/PAGOS.md).

## Stack

- **App**: Next.js 14 (export estático) + TypeScript + Tailwind, como **PWA**:
  se instala desde el navegador, sin tiendas ([docs/PWA.md](docs/PWA.md)).
- **Backend**: Supabase (Auth, Postgres con RLS, Storage, Realtime, Edge Functions).
- **Pagos**: Mercado Pago (Checkout Pro con `marketplace_fee` + suscripciones).
- **Push**: Web Push (VAPID) desde la Edge Function `send-push`, sin Firebase.
- **Estado**: TanStack Query · **Íconos**: Lucide.

## Puesta en marcha

```bash
npm install
cp .env.example .env.local   # completar
npm run dev                  # http://localhost:3000
```

Variables (`.env.local` en desarrollo, secrets del repo en GitHub):
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (`npm run vapid`).
Se inlinean en el build: si cambian, hay que volver a compilar.

### Base de datos

En **Supabase → SQL Editor**, correr las migraciones de
`supabase/migrations/` **en orden numérico**. Si la base ya existe, primero
`000_diagnostico.sql`: lista qué falta sin modificar nada. De la `021` en
adelante son nuevas de esta versión y se pueden volver a correr sin problema.

> ⚠️ Después de aplicar la `021`, **rotar la service_role key**: hasta ahí
> estaba expuesta (detalle en [docs/AUDITORIA_2026-12.md](docs/AUDITORIA_2026-12.md)
> y el paso a paso en [docs/PWA.md](docs/PWA.md#️-rotar-la-service_role-key-obligatorio)).

### Edge Functions

| Función | Para qué | Deploy |
|---|---|---|
| `send-push` | Push web | `--no-verify-jwt` |
| `mp-connect` | El negocio conecta Mercado Pago | normal |
| `mp-oauth` | Vuelta del OAuth de MP | `--no-verify-jwt` |
| `checkout` | Pedidos, planes, Plus, devoluciones | normal |
| `mp-webhook` | Confirmaciones de Mercado Pago | `--no-verify-jwt` |
| `cleanup-storage` | Limpieza de archivos | normal |

Secrets y configuración: [docs/PWA.md](docs/PWA.md) y [docs/PAGOS.md](docs/PAGOS.md).

### Publicar

Push a `main` → GitHub Actions publica en GitHub Pages. Las apps instaladas
reciben la versión nueva con un "Actualizar".

```bash
npm run verify   # typecheck + lint + chequeos de embeds y spinners
npm run build    # export estático en out/
```

## Estructura

```
src/
├── app/
│   ├── page.tsx              # Inicio: historias, promos, novedades de negocios
│   ├── instalar/             # Guía de instalación por plataforma
│   ├── local/                # Página pública del negocio (perfil + carta + carrito)
│   ├── pedidos/              # Mis pedidos (seguimiento en vivo)
│   ├── plus/                 # Pintó Plus (insignia de verificado)
│   ├── mensajes/             # Chat con negocios (con fotos)
│   ├── planes/               # Planes sociales (chat, fotos, valorar)
│   ├── campana/ reservas/ favoritos/ fidelidad/ avisos/ perfil/ explorar/ cerca/ feed/
│   ├── negocio/
│   │   ├── pedidos/          # Cola de pedidos en vivo
│   │   ├── publicar/         # Publicaciones e historias
│   │   ├── catalogo/         # Carta / productos
│   │   ├── cobros/           # Conectar Mercado Pago
│   │   ├── plan/             # Mensualidad y visibilidad
│   │   ├── ajustes/          # Respuesta automática, logo, QR del local
│   │   └── campanas/ reservas/ checkin/ fidelidad/ finanzas/ mensajes/
│   └── admin/                # Ingresos, negocios, denuncias, campañas
├── components/ (layout, pwa, social, business, admin, shared)
├── lib/
│   ├── pwa.ts                # Instalación, actualización y push web
│   ├── supabase.ts auth.tsx business.ts cart.ts offers.ts …
public/
├── sw.js                     # Service worker (caché, push, compartir)
└── icons/
supabase/
├── migrations/               # 001 → 025
└── functions/                # send-push, checkout, mp-*, cleanup-storage
```

## Roles

| Rol | Acceso |
|-----|--------|
| `user` | Explorar, planes, pedidos, chat, favoritos, Plus |
| `business` | Panel, pedidos, publicar, catálogo, cobros, promos |
| `admin` | Ingresos, moderación, destacar (se otorga a mano: [docs/ADMINISTRACION.md](docs/ADMINISTRACION.md)) |

## Documentación

- [docs/PWA.md](docs/PWA.md): instalación, push, publicar versiones, rotar claves.
- [docs/PAGOS.md](docs/PAGOS.md): el modelo de ingresos y cómo configurar Mercado Pago.
- [docs/ADMINISTRACION.md](docs/ADMINISTRACION.md): qué se maneja solo y qué requiere intervención.
- [docs/MONETIZACION.md](docs/MONETIZACION.md): promos condicionadas y planes.
- [docs/AUDITORIA_2026-12.md](docs/AUDITORIA_2026-12.md): la última auditoría.
- [docs/RETENCION.md](docs/RETENCION.md), [docs/WEB_GITHUB_PAGES.md](docs/WEB_GITHUB_PAGES.md).
