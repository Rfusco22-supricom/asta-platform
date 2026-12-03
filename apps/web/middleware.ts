import { NextResponse, type NextRequest } from 'next/server';
import { vieneDeOtroSitio } from './lib/origen';

/**
 * Renueva el access token antes de que la página se renderice.
 *
 * ── Por qué aquí y no en el Server Component ─────────────────────────────────
 *
 * Un Server Component NO puede escribir cookies durante el render. Como el
 * access token dura 15 minutos, sin esto el usuario vería `/login` cada cuarto
 * de hora aunque su sesión siguiera viva 30 días.
 *
 * El middleware de Next sí puede, y corre antes del render. Es el único sitio
 * del framework donde este refresco encaja.
 */

const COOKIE_ACCESS = 'asta_at';
const COOKIE_REFRESH = 'asta_rt';
const COOKIE_USER = 'asta_u';

const MIDDLEWARE_URL = process.env.MIDDLEWARE_URL ?? 'http://localhost:3001';

type Renovacion =
  | { ok: true; accessToken: string; expiraEn: number; usuario: { id: string; nombre: string; role: string }; refresh: string | null }
  | { ok: false };

/**
 * Renovaciones en curso o recién hechas, por refresh token.
 *
 * Al volver a una pestaña tras más de 15 minutos salen A LA VEZ la página, sus
 * prefetch y el contador de avisos, todas con el mismo `asta_rt` y sin
 * `asta_at`. Cada una renovaba por su cuenta: la primera rotaba el token y las
 * demás llegaban con uno ya rotado, que el middleware tomaba por robo y cerraba
 * todas las sesiones de la persona. Aquí la primera renueva y las demás reciben
 * su mismo resultado.
 *
 * El resultado se guarda unos segundos después de llegar: alguna petición sale
 * antes de que el navegador haya guardado la cookie nueva.
 */
const renovaciones = new Map<string, { promesa: Promise<Renovacion>; hasta: number }>();
const RECUERDO_MS = 30_000;

function renovar(refresh: string): Promise<Renovacion> {
  const ahora = Date.now();
  for (const [k, v] of renovaciones) if (v.hasta < ahora) renovaciones.delete(k);
  const ya = renovaciones.get(refresh);
  if (ya) return ya.promesa;

  const promesa = pedirRenovacion(refresh);
  // Mientras está en curso no caduca; al terminar, se recuerda RECUERDO_MS.
  renovaciones.set(refresh, { promesa, hasta: Number.POSITIVE_INFINITY });
  promesa.then(
    () => renovaciones.set(refresh, { promesa, hasta: Date.now() + RECUERDO_MS }),
    // Un fallo de red no se recuerda: la siguiente petición lo vuelve a intentar.
    () => renovaciones.delete(refresh),
  );
  return promesa;
}

async function pedirRenovacion(refresh: string): Promise<Renovacion> {
  const res = await fetch(`${MIDDLEWARE_URL}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: refresh }),
  });
  if (!res.ok) return { ok: false };

  const { data } = (await res.json()) as {
    data: {
      accessToken: string;
      expiraEn: number;
      usuario: { id: string; nombre: string; role: string };
    };
  };

  // El refresh ROTA: el middleware devuelve uno nuevo en su cookie y el
  // anterior queda revocado. Hay que quedarse con el nuevo o el siguiente
  // refresco se leería como reuso y cerraría todas las sesiones.
  const nuevoRefresh =
    res.headers
      .getSetCookie?.()
      ?.find((c) => c.startsWith(`${COOKIE_REFRESH}=`))
      ?.split(';')[0]
      ?.slice(COOKIE_REFRESH.length + 1) ?? null;

  return { ok: true, accessToken: data.accessToken, expiraEn: data.expiraEn, usuario: data.usuario, refresh: nuevoRefresh };
}

export async function middleware(req: NextRequest) {
  // Una petición que cambia algo en `/api/*` tiene que venir del propio panel
  // (CSRF, ver `lib/origen.ts`). Antes que la sesión: no se renueva nada para
  // una petición que se va a rechazar.
  if (req.nextUrl.pathname.startsWith('/api/') && vieneDeOtroSitio(req.method, req.headers)) {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Petición rechazada: no viene del panel.' } }, { status: 403 });
  }

  const access = req.cookies.get(COOKIE_ACCESS)?.value;
  const refresh = req.cookies.get(COOKIE_REFRESH)?.value;

  // Con access válido no hay nada que hacer; sin refresh no hay nada que hacer.
  if (access || !refresh) return NextResponse.next();

  let r: Renovacion;
  try {
    r = await renovar(refresh);
  } catch {
    // El middleware no responde. No se borra la sesión: es un fallo de red, no
    // una sesión inválida, y echar al usuario por un corte de un segundo sería
    // desproporcionado. La página mostrará su propio error.
    return NextResponse.next();
  }

  if (!r.ok) {
    // El refresh murió: puede ser caducidad normal, o que el middleware
    // detectara reuso y revocara todo. En ambos casos toca volver a entrar.
    const salida = NextResponse.next();
    for (const c of [COOKIE_ACCESS, COOKIE_REFRESH, COOKIE_USER]) salida.cookies.delete(c);
    return salida;
  }

  const salida = NextResponse.next();
  const base = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };

  salida.cookies.set(COOKIE_ACCESS, r.accessToken, {
    ...base,
    maxAge: Math.max(30, r.expiraEn - 30),
  });
  salida.cookies.set(COOKIE_USER, JSON.stringify(r.usuario), {
    ...base,
    maxAge: 30 * 86_400,
  });
  if (r.refresh) {
    salida.cookies.set(COOKIE_REFRESH, r.refresh, { ...base, maxAge: 30 * 86_400 });
  }
  return salida;
}

export const config = {
  // Solo en páginas. Los assets estáticos no necesitan sesión y pasar por aquí
  // les añadiría una llamada de red por archivo.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|login).*)'],
};
