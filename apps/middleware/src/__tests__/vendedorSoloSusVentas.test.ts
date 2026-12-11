import { describe, expect, it } from 'vitest';
import { FUERA_DE_CARTERA, SIN_VENDEDOR, deVendedor, delVendedorDesdeFactura, delVendedorDesdeLinea, duenoDeLaVenta } from '../services/ventasAsta.service.js';

/**
 * El vendedor ve lo que le compraron A ÉL (decisión del 11-dic-2026): de los
 * clientes de su cartera, sus facturas y las de quien ya no está. Sin Odoo.
 */

const ACTIVOS = new Set([10, 20]);
const YA_NO_ESTA = 99;

describe('vendedor: solo sus ventas · Smartbit', () => {
  it('le cuenta lo que vendió él', () => {
    expect(deVendedor({ vendedorId: 10 }, 10, ACTIVOS)).toBe(true);
  });

  it('no le cuenta lo que vendió otro vendedor activo', () => {
    expect(deVendedor({ vendedorId: 20 }, 10, ACTIVOS)).toBe(false);
  });

  it('le cuenta lo de quien ya no está o no se sabe quién es: heredó el cliente', () => {
    expect(deVendedor({ vendedorId: YA_NO_ESTA }, 10, ACTIVOS)).toBe(true);
    expect(deVendedor({ vendedorId: null }, 10, ACTIVOS)).toBe(true);
  });

  it('la vista de administración lo ve todo', () => {
    expect(deVendedor({ vendedorId: 20 }, null, ACTIVOS)).toBe(true);
  });
});

describe('vendedor: solo sus ventas · el ranking', () => {
  it('quien la hizo, si está activo y el cliente es suyo', () => {
    expect(duenoDeLaVenta(10, 10, ACTIVOS)).toBe(10);
  });

  it('el que heredó el cliente, si quien la hizo ya no está', () => {
    expect(duenoDeLaVenta(YA_NO_ESTA, 20, ACTIVOS)).toBe(20);
    expect(duenoDeLaVenta(null, 20, ACTIVOS)).toBe(20);
  });

  it('fuera de cartera, si un activo le vende a un cliente de otro o sin comercial', () => {
    expect(duenoDeLaVenta(10, 20, ACTIVOS)).toBe(FUERA_DE_CARTERA);
    expect(duenoDeLaVenta(10, null, ACTIVOS)).toBe(FUERA_DE_CARTERA);
  });

  it('sin vendedor, si ni quien la hizo está ni el cliente tiene comercial', () => {
    expect(duenoDeLaVenta(YA_NO_ESTA, null, ACTIVOS)).toBe(SIN_VENDEDOR);
  });
});

describe('vendedor: solo sus ventas · los dominios de Odoo', () => {
  it('la línea: su cartera y el comercial que le cuenta', () => {
    expect(delVendedorDesdeLinea(10)).toEqual([
      ['partner_id.user_id', '=', 10],
      ['partner_id.parent_id', '=', false],
      ['partner_id.active', '=', true],
      '|',
      '|',
      ['move_id.invoice_user_id', '=', 10],
      ['move_id.invoice_user_id', '=', false],
      ['move_id.invoice_user_id.active', '=', false],
    ]);
  });

  it('la factura: lo mismo, desde el cliente comercial', () => {
    expect(delVendedorDesdeFactura(10)).toContainEqual(['commercial_partner_id.user_id', '=', 10]);
    expect(delVendedorDesdeFactura(10)).toContainEqual(['invoice_user_id.active', '=', false]);
  });
});
