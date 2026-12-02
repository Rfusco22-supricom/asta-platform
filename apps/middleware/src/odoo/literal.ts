/**
 * Un texto para comparar EXACTAMENTE con `=ilike` en un dominio de Odoo.
 *
 * `=ilike` pasa el valor tal cual a un `ILIKE` de PostgreSQL, así que `%` y `_`
 * son comodines. Con lo que teclea un usuario eso es un agujero: escribir
 * `ventas0%` en el login casaba con la cuenta de personal cuyo login empieza
 * así, y servía para descubrir logins sin conocerlos o para bloquearlos por
 * patrón. Se escapan con `\`, el carácter de escape por defecto de PostgreSQL.
 *
 * Se usa `=ilike` y no `=` porque Odoo guarda el login como se escribió y la
 * comparación tiene que ignorar mayúsculas.
 */
export function literalIlike(texto: string): string {
  return texto.replace(/[\\%_]/g, (c) => `\\${c}`);
}
