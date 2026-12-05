# Pintó como PWA

Pintó dejó de ser un APK de Capacitor. Ahora es una app web instalable, igual
que SouthFit: se instala desde el navegador, sin Play Store ni App Store, sin
cuenta de desarrollador y sin pasar por la revisión de las tiendas.

## Cómo se instala (lo que ve la gente)

La app ofrece instalarse sola a partir de la segunda visita, con un cartel
que se puede cerrar y no vuelve por 7 días. La guía completa está en
`/instalar` y se adapta al teléfono:

| Dónde | Qué ve |
|---|---|
| Android con Chrome, Samsung o Edge | Botón **Instalar ahora** (un toque) |
| iPhone con Safari | Compartir → **Agregar a inicio**, con los mismos íconos que va a ver |
| iPhone con Chrome u otro | "Abrí este link en Safari" |
| Dentro de WhatsApp o Instagram | **Abrir en Chrome** (Android) / "Abrir en Safari" (iPhone) |
| Computadora | El link para abrir en el teléfono |

**Avisos en iPhone**: Apple solo permite push con la app **instalada** y con
iOS 16.4 o más nuevo. La tarjeta "Activá los avisos" lo explica y lleva a
`/instalar`.

## Publicar una versión nueva

Cada push a `main` publica en GitHub Pages (`.github/workflows/deploy-web.yml`).
Los teléfonos con la app instalada reciben la versión nueva y ven
**"Hay una versión nueva · Actualizar"**. No se le cambia el código debajo a
nadie a mitad de uso.

### Secrets del repo (GitHub → Settings → Secrets and variables → Actions)

| Secret | Valor |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | publishable / anon key (nunca la service_role) |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | clave pública de push (ver abajo) |

## Notificaciones push (Web Push)

Reemplaza a FCM. No hace falta Firebase.

1. **Claves VAPID**, una sola vez:

   ```bash
   npm run vapid
   ```

   Imprime la pública y la privada. **Guardalas**: si se cambian, todos los
   teléfonos tienen que volver a activar los avisos.

2. Secrets:
   - GitHub: `NEXT_PUBLIC_VAPID_PUBLIC_KEY`
   - Supabase → Edge Functions → Secrets: `VAPID_PUBLIC_KEY`,
     `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:` + tu mail de soporte)

3. Desplegar:

   ```bash
   supabase functions deploy send-push --no-verify-jwt
   ```

   La función ya no confía en el JWT del gateway (la anon key también lo
   pasaba). Ahora exige que quien llama traiga la **service_role key**: el
   trigger de la base la manda desde Vault.

4. Vault (SQL Editor). Si ya estaba configurado desde la `012`, no hace falta
   tocarlo, salvo después de rotar la clave (ver abajo):

   ```sql
   select vault.create_secret('<SERVICE_ROLE_KEY>', 'service_role_key');
   select vault.create_secret('https://<ref>.supabase.co/functions/v1/send-push', 'edge_function_url');
   ```

Cómo funciona: los triggers encolan en `notification_queue`. La `send-push`
**reclama** las filas, sin duplicados entre invocaciones concurrentes, y
manda a cada navegador suscripto del usuario. También manda el número de no
leídos, así el ícono de la app muestra el globito. Las suscripciones muertas
(404/410) se borran solas.

## ⚠️ Rotar la service_role key (obligatorio)

Hasta la migración `021`, la función `push_request_headers()` le devolvía la
**service_role key** a cualquiera que la llamara con la anon key, que es
pública porque viaja en la web. La service_role saltea **todas** las reglas
de seguridad de la base. Hay que asumir que se filtró:

1. Aplicar la `021` (cierra el agujero).
2. Supabase → Project Settings → **JWT Keys** → rotar el secreto. Eso
   regenera la anon y la service_role *legacy*. Si la web usa la
   **publishable key** (`sb_publishable_…`), no se ve afectada; si usa la anon
   legacy, actualizar el secret `NEXT_PUBLIC_SUPABASE_ANON_KEY` en GitHub y
   volver a publicar.
3. Actualizar Vault con la nueva service_role:

   ```sql
   select vault.update_secret(
     (select id from vault.secrets where name = 'service_role_key'),
     '<NUEVA_SERVICE_ROLE_KEY>'
   );
   ```

4. Probar: mandarse un mensaje desde otra cuenta y verificar que llega el push.

## Qué cambió respecto del APK

| Antes (Capacitor) | Ahora (web) |
|---|---|
| `@capacitor/push-notifications` + FCM | Web Push (VAPID) + service worker |
| `@capacitor/local-notifications` | `registration.showNotification` |
| `@capacitor/geolocation` (que en web tiraba "Not implemented") | `navigator.geolocation`, pedido desde un toque |
| `@capacitor/haptics` | `navigator.vibrate` (Android; iPhone no vibra desde la web) |
| App Links + `@capacitor/app` | Los links abren la app instalada por el `scope` del manifest |
| Splash / status bar | `manifest` + `theme-color` + `apple-touch-icon` |
| `android/`, `ios/`, keystore | No existen más |

Extras que antes no había:

- **Compartir a Pintó**: desde la galería, *Compartir → Pintó* abre el
  editor de publicación del negocio con la foto cargada (`share_target`).
- **Globito en el ícono** con los avisos sin leer (Badging API).
- **Atajos** al mantener apretado el ícono: Planes, Mensajes, Mis reservas,
  Panel del negocio.
- Abre al instante aunque la red esté mala: el service worker guarda los
  archivos de la app. Los datos siempre vienen frescos de Supabase.

## Si algo se traba

El service worker no cachea nada de Supabase, y las páginas son
*network-first*: con red siempre se ve lo último. Si una versión del
worker se porta mal, publicar un `public/sw.js` cuyo `activate` llame a
`self.registration.unregister()`. Los navegadores vuelven a pedir `sw.js` en
cada navegación.
