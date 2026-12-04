import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// El `!` de antes mentía: si la variable faltaba, createClient tiraba
// "supabaseUrl is required" durante el prerender de CADA una de las 44
// páginas del export estático, y el error real quedaba enterrado bajo
// "Export encountered errors on following paths". next.config.mjs ahora
// corta antes, pero este mensaje cubre el caso de que alguien importe
// este módulo por fuera del build de Next.
if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Faltan NEXT_PUBLIC_SUPABASE_URL y/o NEXT_PUBLIC_SUPABASE_ANON_KEY. ' +
    'Copiá .env.example a .env.local y completalas. Recordá que se inlinean ' +
    'en tiempo de build: hay que rehacer `next build` y `npx cap sync`.',
  );
}

/**
 * fetch con límite de tiempo.
 *
 * Sin esto, una petición que se cuelga —no que falla— deja a react-query en
 * `pending` para siempre y el usuario ve un spinner eterno, sin error y sin
 * forma de reintentar. Pasó en la home ("Buscando planes...") y en el feed.
 * Con el abort, el cuelgue se convierte en un error normal que react-query
 * reintenta y la UI puede mostrar.
 */
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Lock en memoria para la sesión de auth.
 *
 * supabase-js serializa TODA operación que necesite el token detrás de un
 * lock. En navegador usa navigator.locks y, en varias rutas internas, lo
 * pide sin límite de espera. Si ese lock queda tomado y no se libera, cada
 * consulta posterior se encola detrás y no resuelve nunca: ni error, ni
 * timeout, ni reintento. El sintoma es que de golpe deja de andar todo —
 * primero un insert que "no se manda", despues cualquier pantalla con el
 * spinner eterno.
 *
 * El timeout de fetch no alcanza para esto: la petición HTTP ni siquiera
 * llega a empezar.
 *
 * Una PWA instalada es casi siempre una sola ventana, así que el lock
 * entre pestañas protege poco. Se reemplaza por una cola en memoria.
 *
 * ------------------------------------------------------------------
 * OJO con "soltar la cola si el anterior tarda".
 *
 * La primera versión de esto esperaba al anterior como mucho 5 s y después
 * seguía igual, con la idea de que así nunca se podía esperar para siempre.
 * Era peor el remedio.
 *
 * supabase-js detecta la reentrada —una operación que, desde adentro de la
 * sección crítica, vuelve a pedir el lock— con un booleano de instancia,
 * `lockAcquired`. Mientras es true, la llamada reentrante se encola en
 * `pendingInLock` y se resuelve sola. Ese mecanismo SOLO funciona si la
 * exclusión es de verdad: con dos secciones críticas corriendo a la vez, el
 * `finally` de la segunda pone `lockAcquired = false` mientras la primera
 * sigue adentro. A partir de ahí, una llamada reentrante de la primera ya
 * no se reconoce como tal, toma el camino largo y se encola detrás de la
 * sección que la contiene: se espera a sí misma.
 *
 * Ese es el cuelgue de `getSession()` que dejaba el diagnóstico clavado en
 * el paso 3 y, con él, toda consulta a PostgREST —que necesita el token—
 * en cualquier pantalla.
 *
 * Así que la espera es exclusión real, sin atajos. El plazo va donde
 * corresponde: en la E/S (fetchWithTimeout), que es lo único que puede
 * tardar de verdad. Queda una red de seguridad del lado del que tiene el
 * lock, con un margen holgado, para que un bug imprevisto degrade la app en
 * vez de congelarla.
 */
const LOCK_SAFETY_MS = 30_000;

function createSerialLock() {
  let tail: Promise<unknown> = Promise.resolve();

  return async function serialLock<R>(
    _name: string,
    _acquireTimeout: number,
    fn: () => Promise<R>,
  ): Promise<R> {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });

    // Sin carrera contra un temporizador: quien espera, espera.
    await previous.catch(() => { /* que un fallo previo no bloquee la cola */ });

    // La red de seguridad va acá, en el que tiene el lock, no en el que
    // espera. Con el plazo de fetch en 20 s ninguna sección crítica legítima
    // llega a los 30, así que en la práctica no se dispara nunca.
    const guard = setTimeout(release, LOCK_SAFETY_MS);
    try {
      return await fn();
    } finally {
      clearTimeout(guard);
      release();
    }
  };
}

function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();

  // Si quien llama ya pasó un signal, se respeta y se encadena.
  init.signal?.addEventListener('abort', () => controller.abort(), { once: true });

  const LENTO = new Error('La conexión tardó demasiado. Revisá tu internet y probá de nuevo.');

  let timer: ReturnType<typeof setTimeout>;

  /**
   * El plazo se corta acá, no en el AbortController.
   *
   * La versión anterior solo llamaba a controller.abort() y devolvía la
   * promesa de fetch. Eso da por sentado que fetch HONRA el abort — y el
   * WebView de Android, con la red inestable, a veces deja la promesa sin
   * resolver ni rechazar aunque la aborten. Cuando pasa, react-query se
   * queda en `pending` para siempre: ni error, ni reintento, ni timeout. Es
   * el spinner eterno que fue volviendo pantalla por pantalla.
   *
   * Con la carrera, el plazo se cumple sí o sí: si fetch no contesta a los
   * 20 s, el que llamó recibe un error igual y la UI puede reaccionar. El
   * abort se sigue mandando para liberar la conexión si el WebView colabora.
   */
  const plazo = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(LENTO);
    }, REQUEST_TIMEOUT_MS);
  });

  const pedido = fetch(input, { ...init, signal: controller.signal })
    .catch((err) => {
      if (err?.name === 'AbortError') throw LENTO;
      throw err;
    });

  return Promise.race([pedido, plazo]).finally(() => clearTimeout(timer));
}

// NOTE: When you run `supabase gen types typescript` to generate DB types,
// add the Database generic back: createClient<Database>(...)
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'implicit',
    autoRefreshToken: true,
    // /actualizar-clave recibe el token del mail en el hash de la URL.
    detectSessionInUrl: true,
    // Lock en memoria y no navigator.locks. Lo único que se pierde es la
    // coordinación entre pestañas al refrescar el token, y Supabase la cubre
    // con su intervalo de reutilización del refresh token (10 s). A cambio no
    // hay forma de quedarse esperando un lock del navegador para siempre,
    // que es el cuelgue total que ya sufrió la app.
    lock: createSerialLock(),
  },
  global: { fetch: fetchWithTimeout },
});
