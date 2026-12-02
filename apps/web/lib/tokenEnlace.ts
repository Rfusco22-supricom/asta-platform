/**
 * El token de un enlace de invitación o de restablecer contraseña, solo si tiene
 * la forma de los que genera el middleware (`emitirSecreto`: 32 bytes en
 * base64url, 43 caracteres). Si no, `null`.
 *
 * El token sale de la URL y se pega en la ruta de una petición al middleware.
 * Sin esta comprobación, `/restablecer/..%2F..%2Fkiosk%2Flatido` llegaba como
 * `../../kiosk/latido` y el servidor del panel acababa pidiendo OTRA ruta del
 * middleware, y enseñando su respuesta, a cualquiera sin sesión.
 */
export function tokenDeEnlace(token: string): string | null {
  return /^[A-Za-z0-9_-]{20,128}$/.test(token) ? token : null;
}
