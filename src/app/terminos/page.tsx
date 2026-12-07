import Link from 'next/link';

/*
 * Términos y condiciones de Pintó.
 *
 * BORRADOR PARA REVISIÓN LEGAL: este texto lo tiene que revisar un abogado
 * antes de tomarse como definitivo (Ley 24.240 de Defensa del Consumidor,
 * Res. 424/2020 —botón de arrepentimiento—, Res. 316/2022 —botón de baja—,
 * art. 1110 del Código Civil y Comercial —revocación en 10 días corridos—,
 * Ley 25.326 de datos personales). La página se publica como versión final:
 * la nota va solo acá, nunca en pantalla.
 *
 * Si cambia el modelo de cobro (024/030) o los plazos de 034 (videos de 24 h),
 * hay que actualizar esto y la fecha de "Última actualización".
 */

export default function TerminosPage() {
  return (
    <div className="min-h-screen bg-canvas py-8 px-4">
      <div className="max-w-2xl mx-auto bg-surface rounded-2xl p-6 sm:p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-gradient mb-1">Pintó</h1>
        <h2 className="text-xl font-bold text-ink mb-1">Términos y condiciones</h2>
        <p className="text-faint text-sm mb-6">Última actualización: 6 de diciembre de 2026</p>

        <p className="text-muted text-sm mb-6">
          Estos términos explican cómo funciona Pintó y qué podés esperar de nosotros, tanto si la usás para salir
          como si tenés un negocio. Al crear una cuenta o usar la app, los aceptás. Si no estás de acuerdo con
          algo, no uses Pintó y escribinos: queremos saberlo.
        </p>

        <Section title="1. Qué es Pintó">
          <P>
            Pintó es una app para descubrir qué hacer en tu ciudad: promos, planes con amigos, lo que ofrecen los
            negocios y un chat para hablar con ellos. Se hace en San Fernando del Valle de Catamarca, Argentina.
          </P>
          <P>
            Pintó acerca a las personas con los negocios. No es una tienda: los negocios no venden por la app y
            Pintó no cobra comisión por lo que consumas en un local.
          </P>
        </Section>

        <Section title="2. Cuentas">
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
            <li>Para usar Pintó tenés que tener 13 años o más. Para contratar un plan o Pintó Plus tenés que ser mayor de edad o contar con autorización de tu madre, padre o tutor.</li>
            <li>Los datos que cargás tienen que ser verdaderos. La cuenta es personal: cuidá tu contraseña y avisanos si alguien entró sin tu permiso.</li>
            <li>Una cuenta de negocio la abre quien tiene el negocio o quien lo representa, y responde por lo que se publica en ella.</li>
            <li>Podés eliminar tu cuenta cuando quieras desde Perfil → Eliminar mi cuenta.</li>
          </ul>
        </Section>

        <Section title="3. Contenido y conducta">
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
            <li>Lo que publicás (fotos, videos, mensajes, reseñas, planes) es tuyo. Nos das permiso para mostrarlo dentro de Pintó mientras esté publicado.</li>
            <li>Publicá solo fotos y videos que sean tuyos o que tengas derecho a usar, y no subas imágenes de otras personas sin su permiso.</li>
            <li><b>Los videos duran 24 horas:</b> pasado ese tiempo se borran solos, junto con el archivo. Las fotos quedan hasta que las borres o según los plazos de la <Link href="/privacidad" className="text-brand-500 underline">Política de privacidad</Link>.</li>
            <li>No está permitido: acosar, amenazar o discriminar; publicar contenido sexual, violento o ilegal; hacer spam o engañar; hacerse pasar por otra persona o negocio.</li>
            <li>Podés <b>denunciar</b> cualquier publicación, perfil, plan o negocio desde la app y <b>bloquear</b> a quien no quieras que te contacte. Revisamos las denuncias y podemos sacar contenido, ocultar un negocio o suspender una cuenta que no cumpla estas reglas.</li>
          </ul>
        </Section>

        <Section title="4. Negocios: prueba, planes y visibilidad">
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
            <li><b>Prueba gratis de 30 días</b> desde que creás tu negocio, con todo funcionando y sin cargar tarjeta.</li>
            <li>Después, para seguir visible hace falta un <b>plan mensual</b>. Los precios y lo que incluye cada plan están en Mi plan, antes de contratar.</li>
            <li>El pago se hace por <b>Mercado Pago</b> con <b>débito automático</b>: se cobra solo cada mes hasta que lo canceles.</li>
            <li>Podés <b>cancelar cuando quieras</b> desde Mi plan, sin permanencia ni costo. Tu negocio sigue visible hasta el final del período que ya pagaste y después no se te cobra más.</li>
            <li>Si un pago no entra, tenés <b>3 días de gracia</b>. Pasado ese plazo tu negocio deja de aparecer para gente nueva (quienes ya te escribieron o reservaron te siguen viendo). Al pagar, volvés a aparecer en el momento.</li>
            <li>Los precios pueden cambiar. Si cambian, te avisamos antes de que se aplique a tu próximo cobro, y podés cancelar si no te conviene.</li>
          </ul>
        </Section>

        <Section title="5. Pintó Plus">
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
            <li>Pintó Plus es una suscripción mensual para personas. El precio se muestra en la pantalla de Pintó Plus antes de contratar y se cobra por Mercado Pago con débito automático.</li>
            <li>La <b>primera vez</b> que te suscribís tenés un período de <b>prueba gratis</b>. Si cancelás antes de que termine, no se te cobra nada.</li>
            <li>Los <b>beneficios los da cada local</b> adherido: cada negocio decide qué ofrece y puede cambiarlo o dejar de ofrecerlo. Pintó muestra dónde usarlos, pero no garantiza un beneficio puntual en un local determinado.</li>
            <li>Podés cancelar cuando quieras desde la pantalla de Pintó Plus. Seguís siendo Plus hasta el final del período que pagaste.</li>
          </ul>
        </Section>

        <Section title="6. Pedidos, reservas y pagos en el local">
          <P>
            Los negocios no venden por la app. Cuando hacés un pedido o una reserva desde Pintó, le estás avisando
            al negocio: <b>se paga en el local</b>, directamente al negocio. El precio, la calidad, la atención y
            el cumplimiento de lo que ofrece cada negocio son responsabilidad de ese negocio.
          </P>
        </Section>

        <Section title="7. Derecho de revocación (arrepentimiento)">
          <P>
            Si contrataste un plan de negocio o Pintó Plus, tenés <b>10 días corridos</b> desde la contratación
            para arrepentirte, sin dar explicaciones y sin costo. Lo pedís desde el{' '}
            <Link href="/arrepentimiento" className="text-brand-500 underline">Botón de arrepentimiento</Link>,
            que funciona aunque no tengas sesión iniciada. Te damos un número de trámite y te respondemos por mail.
            Si ya se te cobró, te devolvemos el importe por el mismo medio de pago.
          </P>
        </Section>

        <Section title="8. Baja">
          <P>
            Podés dar de baja tu plan o tu Pintó Plus en cualquier momento desde el{' '}
            <Link href="/baja" className="text-brand-500 underline">Botón de baja</Link>, con la misma facilidad con
            la que lo contrataste. Si no podés entrar a tu cuenta, escribinos a <b>soporte@pinto.app</b> y lo hacemos
            por vos.
          </P>
        </Section>

        <Section title="9. Responsabilidad">
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
            <li>Hacemos lo posible para que Pintó funcione siempre y bien, pero puede haber cortes, errores o demoras (por ejemplo, de Mercado Pago, de la red o de los proveedores que usamos).</li>
            <li>La información de cada negocio (horarios, precios, promos, catálogo) la carga el propio negocio. Los planes y encuentros los organizan las personas: cuidate al juntarte con alguien que no conocés.</li>
            <li>Pintó no responde por lo que pase en un local ni entre personas fuera de la app, sin perjuicio de los derechos que te da la Ley 24.240 de Defensa del Consumidor.</li>
          </ul>
        </Section>

        <Section title="10. Datos personales">
          <P>
            Cómo usamos y cuidamos tus datos está en la{' '}
            <Link href="/privacidad" className="text-brand-500 underline">Política de privacidad</Link>.
            Los pagos los procesa Mercado Pago: Pintó no guarda los datos de tu tarjeta.
          </P>
        </Section>

        <Section title="11. Cambios a estos términos">
          <P>
            Si cambiamos algo importante, te avisamos por la app antes de que se aplique. Si seguís usando Pintó
            después, se entiende que aceptás los términos nuevos.
          </P>
        </Section>

        <Section title="12. Contacto">
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
            <li>Email: <b>soporte@pinto.app</b></li>
            <li>San Fernando del Valle de Catamarca, Argentina</li>
          </ul>
        </Section>

        <Section title="13. Ley aplicable">
          <P>
            Estos términos se rigen por las leyes de la República Argentina. Si sos consumidor, podés reclamar ante
            la autoridad de Defensa del Consumidor y ante los tribunales que correspondan a tu domicilio.
          </P>
        </Section>

        <div className="mt-8 pt-6 border-t border-line flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-faint">
          <Link href="/privacidad" className="underline min-h-[32px] inline-flex items-center">Política de privacidad</Link>
          <Link href="/arrepentimiento" className="underline min-h-[32px] inline-flex items-center">Botón de arrepentimiento</Link>
          <Link href="/baja" className="underline min-h-[32px] inline-flex items-center">Botón de baja</Link>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-5">
      <h3 className="font-semibold text-ink text-sm mb-2">{title}</h3>
      {children}
    </div>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}
