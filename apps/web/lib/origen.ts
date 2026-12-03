/**
 * ¿Viene de otro sitio esta petición que cambia algo? Para cortar CSRF en las
 * rutas `/api/*` del panel.
 *
 * Las rutas que escriben (crear una API key, guardar el sell-out, mandar un
 * pedido, invitar…) leían el cuerpo con `req.json()`, que también acepta un
 * `text/plain` que un formulario de otra web puede mandar sin permiso del
 * navegador. La cookie de sesión es `SameSite=Lax`, que para eso no basta
 * frente a un subdominio hermano. Aquí se mira de dónde viene:
 *
 *   · Con `Origin` (todos los navegadores lo mandan en un POST), tiene que ser
 *     el mismo host que el del panel. `null` (iframes aislados, algunas
 *     redirecciones) no vale.
 *   · Sin `Origin`, `Sec-Fetch-Site` no puede decir `cross-site` ni `same-site`.
 *   · Sin ninguna de las dos no es un navegador (curl, un script): no hay
 *     cookie que robar y pasa; el middleware Express decide con el token.
 *
 * GET, HEAD y OPTIONS no cambian nada y no se miran. Las acciones de servidor
 * de Next (formularios de las páginas) traen su propia comprobación de origen.
 *
 * El host del panel sale de `X-Forwarded-Host` (detrás del proxy de EasyPanel)
 * o de `Host`.
 */
export function vieneDeOtroSitio(metodo: string, cabeceras: Headers): boolean {
  if (metodo === 'GET' || metodo === 'HEAD' || metodo === 'OPTIONS') return false;

  const hosts = [cabeceras.get('x-forwarded-host')?.split(',')[0]?.trim(), cabeceras.get('host')?.trim()]
    .filter((h): h is string => Boolean(h))
    .map((h) => h.toLowerCase());

  const origen = cabeceras.get('origin');
  if (origen !== null) {
    let host: string;
    try {
      host = new URL(origen).host.toLowerCase();
    } catch {
      return true; // «null» u otra cosa que no es una URL
    }
    return !hosts.includes(host);
  }

  const sitio = cabeceras.get('sec-fetch-site');
  return sitio === 'cross-site' || sitio === 'same-site';
}
