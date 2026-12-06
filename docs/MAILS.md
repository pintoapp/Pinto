# Mails de Pintó (Brevo)

Supabase manda los mails de la cuenta: confirmar el registro, recuperar la
contraseña, cambiar el mail. Con su servicio de prueba el tope es **2 mails
por hora para todo el proyecto**, así que el tercer registro de la hora falla
("Ahora no podemos mandar el mail de confirmación"). Por eso los mails salen
por **Brevo** (gratis: 300 por día).

## 1. Cuenta de Brevo

1. Crear la cuenta en <https://www.brevo.com> (plan Free).
2. **Remitente**: menú de la cuenta → *Senders, Domains & Dedicated IPs* →
   *Senders* → *Add a sender*. Nombre `Pintó` y el mail desde el que salen
   los mensajes. Brevo manda un código a ese mail para verificarlo.
3. **Clave SMTP**: menú de la cuenta → *SMTP & API* → pestaña *SMTP* →
   *Generate a new SMTP key*. Copiarla en ese momento (después no se vuelve
   a ver). En la misma pantalla están el **servidor**, el **puerto** y el
   **login** (un usuario del estilo `xxxx@smtp-brevo.com`, distinto del mail
   con que se entra a Brevo).

Si Brevo pide activar la cuenta para mails transaccionales, hay que completar
el formulario que muestra. Puede tardar unas horas.

## 2. Conectarlo en Supabase

Dashboard → **Authentication → Emails → SMTP Settings** → *Enable custom SMTP*:

| Campo | Valor |
|---|---|
| Sender email | el remitente verificado en Brevo |
| Sender name | `Pintó` |
| Host | `smtp-relay.brevo.com` |
| Port | `587` |
| Username | el **login** SMTP de Brevo |
| Password | la **clave SMTP** de Brevo |
| Minimum interval per user | `60` segundos |

Después, **Authentication → Rate Limits** → *Rate limit for sending emails*:
`100` por hora (con SMTP propio Supabase deja subirlo).

## 3. Textos en español

**Authentication → Emails → Templates**. Para cada plantilla, el asunto y el
HTML de `supabase/templates/`:

| Plantilla | Asunto | Archivo |
|---|---|---|
| Confirm signup | `Confirmá tu mail de Pintó` | `confirmar.html` |
| Reset password | `Tu contraseña nueva de Pintó` | `recuperar.html` |
| Change email address | `Confirmá tu mail nuevo en Pintó` | `cambio-mail.html` |
| Magic link | `Tu link para entrar a Pintó` | `link-magico.html` |

Todas usan `{{ .ConfirmationURL }}`, que respeta la página a la que vuelve la
app (`/confirmado`, `/actualizar-clave`).

## 4. Probar

1. Registrarse con un mail real que no tenga cuenta.
2. Tiene que llegar "Confirmá tu mail de Pintó", y el botón tiene que abrir
   `/confirmado` con la cuenta activada.
3. Si no llega: Brevo → *Transactional* → *Logs* dice si salió, rebotó o
   quedó bloqueado. En Supabase: *Logs → Auth*.

**Spam**: con un remitente de Gmail u Hotmail, algunos mails pueden ir a spam,
porque Brevo no puede firmar en nombre de esos dominios. Se arregla del todo
con un dominio propio verificado en Brevo (registros DKIM y DMARC).
