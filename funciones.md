# Funciones de Pintó: qué hace la app

> La fuente de los posts que muestran "las bondades" de la app. Cada post explica **una** función: qué problema resuelve y cómo se usa.
> Sacado de la app (README y pantallas de `main`, 2026-12-07). **Si una función no está acá, no existe para el bot.** Cuando la app cambie, se actualiza este archivo antes que cualquier post.

**Regla de oro: en Pintó no se paga nada por la app.** Las reservas y los pedidos para retirar se pagan **en el local**. Lo único que se paga por la app son las suscripciones: el plan del negocio y Pintó Plus.

## Para las personas

| id | Función | Qué resuelve / cómo se usa |
|---|---|---|
| `promos-cerca` | **Promos cerca tuyo** | Muestra las promos de los negocios ordenadas por distancia: lo que está a la vuelta, primero. |
| `explorar` | **Explorar negocios** | Buscador de locales de la ciudad, por nombre y por categoría. |
| `perfil-negocio` | **La página de cada negocio** | Como su perfil de Instagram, pero con todo junto: quién es, cómo contactarlo, sus publicaciones, su carta o lista de precios y sus promos vigentes. |
| `carta-precios` | **Carta con precios** | Ves los productos o servicios con precio y foto **antes de ir**. Chau "pasame los precios por privado". |
| `historias` | **Historias de los negocios** | Los locales que seguís suben historias de 24 h; aparecen arriba en el inicio. |
| `seguir-negocios` | **Seguir a tus negocios** | Te llegan sus publicaciones nuevas en tu feed y un aviso cuando publican algo. |
| `planes` | **Planes con amigos** | Armás un plan o te sumás a uno, con chat y fotos del plan. En las promos para grupos, el descuento crece con el grupo. |
| `reservas` | **Reservas y turnos** | Pedís mesa, turno o lugar (según el rubro) desde la página del negocio; el local confirma y te enterás en la app. Pagás allá. |
| `pedidos-retirar` | **Pedidos para retirar** | Si el negocio lo acepta, le pedís y te avisa cuando está listo. Pagás al retirar. |
| `chat` | **Chat con el local** | Le escribís al negocio desde la app (con fotos) y la respuesta te queda en "Mensajes". |
| `fidelidad` | **Tarjetas de fidelidad** | Los negocios con programa de fidelidad te suman sellos con el QR al visitarlos; tu progreso queda en "Mis tarjetas". |
| `favoritos` | **Favoritos** | Guardás promos para tenerlas a mano. |
| `avisos` | **Avisos** | Una bandeja con todo lo que te pasó: respuestas, confirmaciones, alguien que se quiere sumar a tu plan. |
| `plus` | **Pintó Plus** | El club de beneficios: beneficios en locales adheridos, con prueba gratis para quien nunca lo tuvo. Todavía en preparación: hablá de él como "se viene". |
| `instalar` | **Sin Play Store ni App Store** | Se instala desde el navegador en un toque (Android) o dos pasos en Safari (iPhone), y recibís notificaciones como cualquier app. |

## Para los negocios

| id | Función | Qué resuelve / cómo se usa |
|---|---|---|
| `n-vidriera` | **Tu vidriera** | Publicaciones y historias como en Instagram. Una publicación puede llevar un botón a un producto o a una promo ("Ver en la carta"). |
| `n-catalogo` | **Carta / catálogo** | Cargás productos o servicios con precio y foto; las palabras se adaptan al rubro (carta, servicios, lista de precios). |
| `n-promos` | **Promos** | Promos con condiciones (por ejemplo, por cantidad de personas) que la gente encuentra por cercanía. |
| `n-reservas` | **Reservas, turnos y pedidos** | Te llegan con nombre y cara, con botones grandes para confirmar o rechazar, y la bandeja se actualiza sola. |
| `n-checkin` | **Check-in por QR** | En el mostrador escaneás el QR del cliente para validar su reserva y sumarle sellos. |
| `n-fidelidad` | **Fidelidad** | Tu tarjeta de sellos digital: el cliente vuelve y lo ves. |
| `n-chat` | **Chat con respuestas automáticas** | Mensaje de bienvenida y respuestas rápidas, como WhatsApp Business, pero dentro de Pintó. |
| `n-resultados` | **"Lo que Pintó te trajo"** | Números concretos: cuánta gente vino (reservas, retiros, canjes, check-ins), cuántos eran nuevos y cuánto vale frente a lo que pagás. |
| `n-prueba` | **30 días gratis** | Al crear el negocio tenés 30 días de prueba; después, un plan mensual para seguir apareciendo. Cualquier rubro: gastronomía, ropa, servicios, gimnasios… |
| `n-sin-comision` | **Sin comisión por venta** | Pintó no vende por vos ni se queda con un porcentaje: te lleva gente al local, y el cliente paga allá como siempre. |

## Cómo se usa en los posts
- Un post = una función. Poné su `id` en el campo `funcion` del `post.json`.
- Elegí la función que **hace más tiempo** que no se muestra (o que nunca se mostró), dentro del público del día según `calendario.md`.
- Contalo como un beneficio concreto ("Mirá los precios antes de ir"), no como un nombre de pantalla.
- No agregues detalles que no estén en esta tabla: ni precios, ni porcentajes, ni plazos distintos de los 30 días.
