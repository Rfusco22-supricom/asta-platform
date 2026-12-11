import type { OdooDomain } from '../odoo/client.js';

/**
 * El comercial de una factura que le cuenta a un vendedor: él, o nadie, o
 * alguien que ya no está (usuario desactivado en Odoo). Lo que vendió quien se
 * fue pasa a quien heredó el cliente (decisión del 11-dic-2026).
 *
 * Solo la condición del comercial: la cartera va aparte (ver
 * `delVendedorDesdeLinea` en `ventasAsta.service`, que junta las dos). Sin
 * dependencias, para que la usen también los módulos que `ventasAsta.service`
 * importa.
 *
 * @param campo el comercial dicho desde el modelo que se busca:
 *   `invoice_user_id` en `account.move`, `move_id.invoice_user_id` en la línea.
 */
export function comercialQueCuenta(odooUserId: number, campo: 'invoice_user_id' | 'move_id.invoice_user_id'): OdooDomain {
  return [
    '|',
    '|',
    [campo, '=', odooUserId],
    [campo, '=', false],
    // Con `active` en el dominio, Odoo busca también entre los desactivados.
    [`${campo}.active`, '=', false],
  ];
}
