// Genera el par de claves VAPID para el push web. Se corre UNA vez:
//   npm run vapid
// Cambiar las claves después invalida todas las suscripciones existentes
// (cada teléfono tendría que volver a activar los avisos).
import { webcrypto as crypto } from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
const priv = (await crypto.subtle.exportKey('jwk', kp.privateKey)).d;

console.log(`
Claves VAPID nuevas (guardalas: NO se pueden regenerar sin romper las suscripciones)

1) GitHub → Settings → Secrets and variables → Actions → New repository secret
   NEXT_PUBLIC_VAPID_PUBLIC_KEY = ${pub}

   (y en tu .env.local para desarrollo)

2) Supabase → Edge Functions → Secrets
   VAPID_PUBLIC_KEY  = ${pub}
   VAPID_PRIVATE_KEY = ${priv}
   VAPID_SUBJECT     = mailto:tu-mail-de-soporte@ejemplo.com
`);
