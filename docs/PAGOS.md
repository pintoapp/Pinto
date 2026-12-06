# Cobros de Pintó (Mercado Pago)

Cómo cobra Pintó, qué hay que configurar una vez y cómo verificar que anda.

---

## El modelo

**Los negocios no cobran por la app.** Pintó les lleva gente: promos,
reservas de mesa, pedidos para retirar (se pagan en el local), check-ins,
la carta, historias, publicaciones y chat. El negocio ve todo eso en
**Lo que Pintó te trajo** (`/negocio/resultados`, migración `028`) y el día
1 de cada mes le llega el resumen: es lo que justifica la mensualidad. (Decisión del 2026-12-05: hasta
la migración `027` hubo pedidos pagos con comisión; se sacaron.)

Lo único que se cobra va a la cuenta de Mercado Pago de Pintó:

| Ingreso | Quién paga | Cómo | Dónde se ve |
|---|---|---|---|
| **Mensualidad del negocio** (Starter / Pro) | El negocio | Suscripción de MP, débito automático | Admin → Ingresos |
| **Pintó Plus** | Personas: club de beneficios en los locales (ver abajo) | Suscripción de MP, primera semana gratis | Admin → Ingresos |

Nadie transfiere nada a mano.

### Visibilidad de los negocios: pagan para aparecer

- Al crear el negocio: **30 días de prueba gratis**, visible para todos.
- Para seguir visible: **plan pago al día**. El plan pago es también la
  insignia de **verificado**.
- Si deja de pagar (cancela, o MP no puede cobrarle): **3 días de gracia**,
  con avisos al dueño a 3 días, a 1 día y el día del corte.
- Pasado eso **desaparece solo** de Inicio, Explorar, el mapa, las promos,
  la carta, las historias y las publicaciones. No depende de ningún cron:
  `businesses.listed_until` es una fecha y las reglas de la base comparan
  contra la hora actual.
- Quien ya tenía una reserva, un check-in o un chat con ese negocio lo sigue
  viendo, para que su historial no quede con agujeros.
- Cuando vuelve a pagar, reaparece en el acto. Si estuvo oculto **7 días o
  más**, les llega "🎉 ¡Volvió X a Pintó!" a sus seguidores y a quienes
  reservaron o hicieron check-in (como mucho una vez cada 30 días, y nunca a
  quien bloqueó al dueño o apagó los avisos de ese negocio). Migraciones
  `026` y `027`.

### Pintó Plus: el club de beneficios (migración `030`)

Plus se vende por lo que le da a la persona, no como insignia:

- **Beneficio Plus en cada local.** El negocio carga en Ajustes algo fijo
  para Plus ("postre de regalo", "10% extra") y cuánto vale más o menos. Se
  ve con una etiqueta dorada en su perfil, su carta y sus promos. El cliente
  muestra su **tarjeta Plus** (QR en `/plus`) y el negocio la escanea en
  *Validar reserva*, o lo aplica desde una reserva o un pedido. Uno por
  persona, por local, por día. Lo da el local: a Pintó no le cuesta nada.
- **Promos con cupo, 2 h antes que nadie** (`plus_early_minutes`). A los
  Plus que siguen al local les llega el aviso.
- **Sellos dobles** en las tarjetas de fidelidad.
- **Prioridad:** sus reservas y pedidos llegan marcados "⭐ Cliente Plus" y
  arriba de la bandeja.
- **Cuánto ahorraste:** `/plus` y el perfil muestran el ahorro del mes.
- Insignia de verificado y anillo dorado en la foto.
- **Primera semana gratis** (`plus_trial_days`) para quien nunca tuvo Plus:
  el primer cobro de Mercado Pago se corre esos días.

**Lanzamiento:** Plus no se vende hasta que haya `plus_min_businesses` (10)
locales visibles con beneficio. Antes, `/plus` muestra el avance ("7 de 10")
y la gente se anota; al llegar al mínimo se lanza solo, les avisa, y queda
lanzado aunque después baje. Para cambiar los números:

```sql
update public.platform_settings set plus_min_businesses = 5, plus_early_minutes = 90, plus_trial_days = 7;
```

El negocio ve en **Lo que Pintó te trajo** cuántos clientes Plus le llegaron
y cuánto beneficio dio.

### "Verificado" = pagó

- **Negocio verificado** = tiene un plan pago vigente.
- **Persona verificada** = tiene Pintó Plus vigente.

Lo mantienen triggers de la base (`sync_business_verified`,
`sync_user_verified`). Nadie lo toca a mano, ni siquiera el admin desde la app.

### Medios de pago

Tarjeta de crédito, débito y dinero en cuenta de Mercado Pago. **Sin
efectivo.** Con tarjeta de **débito**, que la suscripción se pueda cobrar
depende del banco emisor: conviene probarlo con una tarjeta real antes de
anunciarlo.

---

## Configuración (una sola vez)

### 1. Crear la aplicación en Mercado Pago

1. Entrar con la cuenta de Mercado Pago **de Pintó** (la que va a recibir la
   plata) a <https://www.mercadopago.com.ar/developers/panel/app>.
2. **Crear aplicación** → *Suscripciones*. No hace falta marketplace ni
   OAuth: los negocios no conectan su cuenta.
3. **Webhooks** → URL de producción:
   `https://<PROJECT_REF>.supabase.co/functions/v1/mp-webhook`
   Evento: **Planes y suscripciones**. Copiar la **clave secreta** que muestra.
4. Copiar de *Credenciales de producción* el **Access Token**.

### 2. Secrets de las Edge Functions

Supabase Dashboard → Edge Functions → **Secrets**:

| Secret | Valor |
|---|---|
| `MP_ACCESS_TOKEN` | Access Token de producción de la cuenta de Pintó |
| `MP_WEBHOOK_SECRET` | Clave secreta de Webhooks |
| `SITE_URL` | `https://pintoapp.github.io/Pinto` (o el dominio propio) |

### 3. Desplegar las funciones

```bash
supabase functions deploy checkout
supabase functions deploy mp-webhook --no-verify-jwt   # lo llama Mercado Pago
```

`mp-webhook` no lleva JWT de Supabase porque lo llama Mercado Pago. Nunca
cree lo que dice la notificación: con el id vuelve a consultar la API de MP,
y lo que conteste MP es lo que cuenta. Si la notificación trae firma
(`x-signature`), también la valida.

### 4. Migraciones

Correr en orden hasta la `030`. Todas se pueden volver a correr sin romper
nada. La `027` borra las tablas de pedidos solo si están vacías.

### 5. Precios

- Precio de Plus: **Admin → Ingresos → Precios de la plataforma**. Arranca
  en $2.499.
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
un *comprador*. Con las credenciales **de prueba** en los secrets:

1. Crear un negocio en Pintó → **Mi plan** → suscribirse a Starter con el
   comprador de prueba y una
   [tarjeta de prueba](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/your-integrations/test/cards)
   (titular `APRO` para aprobado).
2. Al confirmarse, el negocio queda **verificado** y `listed_until` se corre
   al próximo cobro + 3 días.
3. Admin → **Ingresos**: el cobro aparece en *Mensualidades*.
4. Con una persona: **Pintó Plus** → suscribirse → queda verificada.

Para ver qué llegó al webhook:

```sql
select kind, status, amount, created_at from public.payments order by created_at desc limit 20;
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
vencen las suscripciones canceladas al final del período que ya se pagó y
avisan a los negocios que están por ocultarse.
