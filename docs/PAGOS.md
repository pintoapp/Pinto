# Pagos y comisiones (Mercado Pago)

Cómo cobra Pintó, qué hay que configurar una vez y cómo verificar que anda.

---

## El modelo

| Ingreso | Quién paga | Cómo llega la plata | Dónde se ve |
|---|---|---|---|
| **Comisión por venta** | El cliente compra en un negocio | Mercado Pago le acredita al negocio el total **menos** la comisión; la comisión cae sola en la cuenta de Pintó (`marketplace_fee`) | Admin → Ingresos |
| **Mensualidad del negocio** (Starter / Pro) | El negocio, por débito automático de MP | Directo a la cuenta de Pintó | Admin → Ingresos |
| **Pintó Plus** | Personas que quieren la insignia de verificado | Directo a la cuenta de Pintó | Admin → Ingresos |

Nadie transfiere nada a mano. La comisión la separa Mercado Pago en el
momento del pago.

### Visibilidad de los negocios: pagan para aparecer

- Al crear el negocio: **30 días de prueba gratis**, visible para todos.
- Para seguir visible: **plan pago al día**. El plan pago es también la
  insignia de **verificado**.
- Si deja de pagar (cancela, o MP no puede cobrarle): **3 días de gracia**,
  con avisos al dueño a 3 días, a 1 día y el día del corte.
- Pasado eso **desaparece solo** de Inicio, Explorar, el mapa, las promos,
  el catálogo, las historias y las publicaciones. No depende de ningún cron:
  `businesses.listed_until` es una fecha y las reglas de la base comparan
  contra la hora actual.
- Los clientes que ya tenían un pedido, una reserva o un chat con ese
  negocio lo siguen viendo, para que su historial no quede con agujeros.
- Cuando vuelve a pagar, reaparece en el acto. Si estuvo oculto **7 días o
  más**, les llega "🎉 ¡Volvió X a Pintó!" a sus seguidores y a quienes alguna
  vez le compraron o hicieron check-in (como mucho una vez cada 30 días, y
  nunca a quien bloqueó al dueño o apagó los avisos de ese negocio). Migración
  `026`.

### "Verificado" = pagó

Se sacó la verificación de identidad (solicitud + aprobación manual del
admin) y la verificación por canjes de la `020`. Ahora:

- **Negocio verificado** = tiene un plan pago vigente.
- **Persona verificada** = tiene Pintó Plus vigente.

Lo mantienen triggers de la base (`sync_business_verified`,
`sync_user_verified`). Nadie lo toca a mano, ni siquiera el admin desde la app.

### Medios de pago

- **Pedidos**: crédito, débito, dinero en cuenta de Mercado Pago y Mercado
  Crédito (cuotas sin tarjeta). **Sin efectivo** (Rapipago / Pago Fácil): tarda
  horas o días en acreditarse, y un pedido para retirar no puede esperar. Se
  cambia en `supabase/functions/checkout/index.ts` (`EXCLUDED_TYPES`).
- **Suscripciones** (planes de negocio y Plus): tarjeta de crédito y dinero en
  cuenta. Con tarjeta de **débito** depende del banco emisor; conviene
  probarlo con una tarjeta real antes de anunciarlo.

---

## Configuración (una sola vez)

### 1. Crear la aplicación en Mercado Pago

1. Entrar con la cuenta de Mercado Pago **de Pintó** (la que va a recibir la
   plata) a <https://www.mercadopago.com.ar/developers/panel/app>.
2. **Crear aplicación** → tipo de solución: *Pagos online* → *Checkout Pro*.
   Marcar que es un **marketplace / plataforma** (habilita el cobro de
   comisiones en nombre de terceros).
3. En la aplicación:
   - **Redirect URL** (OAuth):
     `https://<PROJECT_REF>.supabase.co/functions/v1/mp-oauth`
   - **Webhooks** → URL de producción:
     `https://<PROJECT_REF>.supabase.co/functions/v1/mp-webhook`
     Eventos: **Pagos**, **Planes y suscripciones**.
     Copiar la **clave secreta** que muestra.
4. Copiar de *Credenciales de producción*: **Access Token**, **Client ID** y
   **Client Secret**.

### 2. Secrets de las Edge Functions

Supabase Dashboard → Edge Functions → **Secrets**:

| Secret | Valor |
|---|---|
| `MP_ACCESS_TOKEN` | Access Token de producción de la cuenta de Pintó |
| `MP_CLIENT_ID` | Client ID de la aplicación |
| `MP_CLIENT_SECRET` | Client Secret de la aplicación |
| `MP_WEBHOOK_SECRET` | Clave secreta de Webhooks |
| `SITE_URL` | `https://nahufigueroa97.github.io/Pinto` (o el dominio propio) |
| `MP_USE_PKCE` | `true` solo si activaste PKCE en la aplicación |

### 3. Desplegar las funciones

```bash
supabase functions deploy mp-connect
supabase functions deploy checkout
supabase functions deploy mp-oauth   --no-verify-jwt   # vuelve Mercado Pago, sin sesión
supabase functions deploy mp-webhook --no-verify-jwt   # lo llama Mercado Pago
```

`mp-oauth` y `mp-webhook` no llevan JWT de Supabase porque los llama Mercado
Pago. Su seguridad es otra: `mp-oauth` valida el `state` de un solo uso, y
`mp-webhook` nunca cree lo que dice la notificación. Con el id vuelve a
consultar la API de MP, y lo que conteste MP es lo que cuenta. Si la
notificación trae firma (`x-signature`), también la valida.

### 4. Migraciones

Correr en orden `022` → `026` (la `021` ya está aplicada). Todas se pueden
volver a correr sin romper nada.

### 5. Precios

- Comisión y precio de Plus: **Admin → Ingresos → Precios de la plataforma**.
  Arranca en 8 % y $2.499.
- Planes de negocio: tabla `pricing_plans`. Arranca en Starter $4.999 y
  Pro $12.999:

```sql
update public.pricing_plans set price_monthly = 6999 where slug = 'starter';
```

Un precio nuevo aplica a las suscripciones nuevas. Mercado Pago no le cambia
el monto a las que ya están activas.

---

## Prueba de punta a punta (antes de anunciarlo)

Mercado Pago tiene **cuentas de prueba** (Panel → Cuentas de prueba): crear
un *vendedor* y un *comprador*. Con las credenciales **de prueba** en los
secrets:

1. Con el vendedor de prueba: crear un negocio en Pintó → **Cobros** →
   *Conectar Mercado Pago* → autorizar. Tiene que volver a
   `/negocio/cobros/?mp=ok`.
2. Cargar un producto en **Catálogo**.
3. Con otro usuario de Pintó: entrar a la página del negocio → agregar el
   producto → *Pagar con Mercado Pago* → pagar con el comprador de prueba y
   una [tarjeta de prueba](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/your-integrations/test/cards)
   (titular `APRO` para aprobado).
4. En segundos el pedido pasa a **Pagado**, al negocio le llega el push
   "Pedido nuevo" y aparece en **Pedidos**.
5. Admin → **Ingresos**: la comisión del pedido aparece en *Comisiones*.
6. **Mi plan** → suscribirse a Starter con el comprador de prueba. Al
   confirmarse, el negocio queda **verificado** y `listed_until` se corre al
   próximo cobro + 3 días.

Para ver qué llegó al webhook:

```sql
select kind, status, amount, platform_fee, created_at from public.payments order by created_at desc limit 20;
```

Y los logs de la función: Dashboard → Edge Functions → `mp-webhook` → Logs.

---

## Operación

```sql
-- ¿Qué negocios están por ocultarse?
select name, listed_until, trial_ends_at from public.businesses
where status = 'active' and listed_until < now() + interval '3 days' order by listed_until;

-- Darle a un negocio un mes gratis a mano (cortesía, canje, error de cobro):
insert into public.business_subscriptions (business_id, plan_id, status, ends_at)
values ('<business_id>', (select id from public.pricing_plans where slug = 'starter'), 'active', now() + interval '30 days');
-- Los triggers lo verifican y lo hacen visible solos.
```

Las tareas que corren solas (cron cada 30 min, `resync_verifications()`):
vencen las suscripciones canceladas al final del período que ya se pagó,
avisan a los negocios que están por ocultarse y dan por vencidos los pedidos
que no se pagaron en una hora.
