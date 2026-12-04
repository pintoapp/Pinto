# Auditoría 2026-12

Revisión completa del código: el cliente (Next.js), la base (migraciones
001-020) y las Edge Functions. El foco fue lo que hace que la app se trabe,
los agujeros de seguridad y lo que se rompe al pasar de APK a PWA. Todo lo de
esta lista está **corregido** en la rama `pwa`, salvo lo que diga lo
contrario.

Migraciones nuevas: `021` (seguridad + push web), `022` (planes), `023`
(negocio), `024` (pagos), `025` (social). Las cinco se probaron aplicando la
cadena completa 001→025 sobre Postgres 15 y corriéndolas dos veces.

---

## Críticos

| # | Dónde | Problema | Arreglo |
|---|---|---|---|
| S1 | `012` `push_request_headers()` | **Cualquiera con la anon key obtenía la service_role key**: la función es SECURITY DEFINER y quedó ejecutable por `anon`. La service_role saltea todas las reglas de la base. | `021` revoca la ejecución. **Hay que rotar la clave** (docs/PWA.md). |
| S2 | `011` `enqueue_notification` | Cualquiera podía mandarle un push con cualquier texto y cualquier ruta a cualquier usuario (phishing, spam). Lo mismo con `sweep_notifications`, `run_all_cleanups` y `maybe_verify_business`. | `021` revoca todas las funciones internas. |
| S3 | `001` policies de `checkins` / `redemptions` | El INSERT solo pedía estar logueado: cualquiera inventaba check-ins y verificaba negocios o inflaba métricas. | `021` borra esas policies; solo escribe `redeem_reservation`. |
| S4 | `001` UPDATE de `reservations` | El dueño reasignaba una reserva a otro usuario y la volvía a canjear. | Trigger `protect_reservation_columns`. |
| S5 | `014` `subs_insert_own` | Un negocio se daba el plan Pro gratis con un INSERT. | Policy borrada; las suscripciones las escribe solo el webhook de MP. |
| C1 | `negocio/nuevo` | Cache con otra clave: el dueño veía "Crear mi negocio" otra vez y terminaba con **dos negocios**; con dos, la mitad del panel decía "no tenés negocio". | Un solo hook `useMyBusiness()` + un negocio por dueño en la base (`023`). |
| C2 | `planes/chat` | Al mandar un mensaje se **perdían los mensajes de los demás** que habían llegado entre dos consultas. | Cursor propio de la consulta, separado de lo que manda uno. |
| C3 | `lib/geolocation` | En web, `@capacitor/geolocation` tira "Not implemented on web": **la ubicación no andaba nunca** en la PWA. | `navigator.geolocation`, pedido desde un toque. |
| C4 | La app entera | No había manifest ni service worker: **no se podía instalar**. | PWA completa (docs/PWA.md). |

## Altos — cuelgues y datos perdidos

| Dónde | Problema | Arreglo |
|---|---|---|
| `negocio/mensajes` | Bajaba **todo** el historial cada 10 s, contaba los no leídos con un bucle dentro de otro y escribía "leído" cada 5 s: con un negocio con movimiento, el teléfono se trababa. | RPC `business_inbox` (una fila por conversación), chat incremental y "leído" solo si hay algo sin leer. |
| `mensajes` (cliente) | Lo mismo del lado del cliente: el historial completo cada 10 s, con el UPDATE adentro de la consulta. | Carga incremental y límites. |
| `negocio/checkin` | La cámara **quedaba prendida** si se salía durante el cartel de permiso o con un doble toque, y el mismo QR rechazado se reenviaba cada 1,5 s. | Control del stream; el mismo código se ignora 6 s; ~8 fps. |
| `negocio/checkin` | `BarcodeDetector` no existe en iPhone: **el QR no se podía escanear en iOS**. | Respaldo con jsQR. |
| `redeem_reservation` | Dos escaneos simultáneos daban doble check-in, doble descuento y doble sello. | `FOR UPDATE` sobre la reserva y la promo. |
| `send-push` | Las invocaciones concurrentes leían las mismas filas: **push duplicados**. | `claim_notifications()` con `SKIP LOCKED`. |
| `planes/detalle` | Aceptar solicitudes ignoraba errores, se pasaba del cupo, y un plan lleno no se reabría nunca. | RPC `accept_plan_request` con lock + trigger lleno⇄abierto. |
| `negocio` | "Confirmar asistencia" dos veces = **ingreso registrado dos veces**. | RPC atómica que solo actúa si la reserva sigue confirmada. |
| `campanas/nueva` | Promo y escalones no se creaban juntos: un error dejaba la promo sin escalones y el reintento gastaba el cupo del plan. | `create_campaign_with_tiers` (todo o nada) y validación en el cliente. |
| `perfil/editar` | Cambiar la foto **borraba la bio** que se estaba escribiendo; un error al guardar intereses los borraba todos y decía "✅ actualizado". | El formulario se inicializa una sola vez y se chequean los errores. |
| `auth.signOut` | Sin red no borraba la sesión: "saliste", y al reabrir seguías adentro. El siguiente usuario del teléfono veía unos 60 s los datos del anterior. | `signOut({scope:'local'})` como respaldo, `queryClient.clear()` al cambiar de cuenta y el id del usuario en las claves de caché. |
| `cerca` | Los pines del mapa no se dibujaban; "no hay promos cerca" mientras cargaba; tomaba 50 filas al azar y filtraba la distancia en el teléfono. | Mapa en estado, QueryState, recuadro geográfico en el servidor. |
| `campana`, `negocio/detalle` | Las vistas **nunca se registraban** (el insert de supabase-js no se manda si no se espera). Las métricas del negocio daban 0. | `void ….then()`. |
| `actualizar-clave` | En la app instalada, el cartel final no tenía salida: el usuario quedaba **encerrado**. | Botón "Volver a Pintó". |
| `reservas` | Nada llevaba a la pantalla del QR: el cliente no podía mostrar su reserva en el local. | Botón "Ver QR". |

## Medios y bajos (resumen)

- Errores que se mostraban como "vacío": chat, bandeja, finanzas ($0), editar
  campaña, reservas/qr, reportar ("Reporte enviado" sin haber guardado nada).
- Consultas sin límite: fotos, mis planes, fidelidad, campañas, finanzas
  (sumaba en el teléfono y se cortaba a las 1000 filas).
- Moderación con falsos positivos (`paco`, `concha`, `matar`…), y sin
  aplicar a negocios ni promos.
- Accesibilidad: labels sin `htmlFor`, botones de ícono sin nombre, áreas de
  toque de menos de 44 px, zoom bloqueado (`userScalable: false`), selector
  de emojis sin teclado.
- Safe areas en iPhone: la barra de "¡Me sumo!" quedaba tapada por la
  navegación, y los inputs de los chats quedaban debajo.
- `campaign_funnel` y `business_limits` respondían a cualquiera; los
  negocios suspendidos por denuncias seguían visibles; tres cuentas
  descartables podían ocultar cualquier negocio (ahora cuentan solo cuentas
  de más de 7 días); perfiles con año de nacimiento y género visibles sin
  cuenta.
- Índices que faltaban en `checkins`, `redemptions`, chat, denuncias y
  suscripciones.

## Pendientes (no se tocaron)

- `delete_my_account()` borra directo de `storage.objects`; en proyectos
  nuevos de Supabase eso está bloqueado y aborta la baja de cuenta. Conviene
  pasarlo a la cola de `storage_cleanup_queue`. No se pudo verificar contra
  un proyecto real.
- `cleanup_orphan_avatars` es O(N·M) con muchos usuarios.
- Falta probar todo en teléfonos reales: el entorno de desarrollo no tiene
  navegador ni Supabase.
