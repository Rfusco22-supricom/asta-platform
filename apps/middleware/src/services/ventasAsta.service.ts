import { readGroup, searchRead, type OdooDomain } from '../odoo/client.js';
import { MARCA_ASTA } from './asta.service.js';
import { FACTURA, NOTA_DE_CREDITO, TIPO_FACTURADO_LINEA } from './criterioFacturacion.js';
import { SIN_INTERCOMPANIA, SIN_INTERCOMPANIA_LINEA } from './intercompania.js';
import { enSede } from './sede.js';
import { comercialQueCuenta } from './comercial.js';
import type { InvoicingQuery, InvoicingSummary } from './invoicing.service.js';
import { compras, deSede, enRango, smartbit, ventasDeClientes, ventasSmartbitDeCliente, type VentaSmartbit } from './smartbit.service.js';

/**
 * Lo que el panel del vendedor cuenta: ASTA, y solo ASTA (decisión del 2-oct-2026).
 *
 * De cada factura cuentan sus LÍNEAS de producto ASTA, sin IVA y en la moneda
 * de la compañía (`-balance` de la línea), con las notas de crédito restando.
 * Una factura con un portátil y un tóner ASTA suma el tóner. «La última compra»
 * es la última factura con ASTA; «por cobrar», la PARTE ASTA del saldo de cada
 * factura con ASTA (`saldoAsta`): Odoo no dice qué línea se pagó, así que el
 * saldo se reparte en proporción a lo que la factura lleva de ASTA (decidido
 * con Supricom el 2026-11-10: el panel solo enseña montos de ASTA).
 *
 * Las ventas a empresas del grupo no cuentan (`intercompania.ts`): ni aquí ni
 * en nada que parta de `LINEAS_ASTA`.
 *
 * Medido en octubre de 2026 en la cartera de un vendedor: lo de ASTA era una
 * parte pequeña de su facturación total, y menos de la mitad de sus clientes
 * con facturas habían comprado ASTA alguna vez.
 */

/** Una línea es de ASTA si su producto es de la marca propia. */
export const LINEA_ASTA: OdooDomain[number] = ['product_id.product_tmpl_id.spiff_brand_id', '=', MARCA_ASTA];

/** Una factura «con ASTA» lleva al menos una línea de la marca. */
export const FACTURA_CON_ASTA: OdooDomain[number] = ['invoice_line_ids.product_id.product_tmpl_id.spiff_brand_id', '=', MARCA_ASTA];

/** Las líneas ASTA de facturas y notas de crédito contabilizadas, sin intercompañía. */
export const LINEAS_ASTA: OdooDomain = [
  ['display_type', '=', 'product'],
  ['parent_state', '=', 'posted'],
  TIPO_FACTURADO_LINEA,
  LINEA_ASTA,
  SIN_INTERCOMPANIA_LINEA,
];

/**
 * Lo que le cuenta a un vendedor, dicho desde la LÍNEA de factura.
 *
 * Decisión del 11-dic-2026: el panel del vendedor enseña lo que el cliente le
 * compró A ÉL, no todo lo que compró el cliente. Antes contaba todo lo de los
 * clientes de su cartera, y un cliente que había pasado de un vendedor a otro
 * le enseñaba al nuevo las ventas del anterior. Ahora, de los clientes de su
 * cartera (el comercial ASIGNADO, como `dominioCartera`), las facturas:
 *
 *   · donde él es el comercial (`invoice_user_id`), o
 *   · cuyo comercial ya no está (usuario desactivado en Odoo) o no hay: lo que
 *     vendió quien se fue pasa a quien heredó el cliente (decidido el mismo día).
 *
 * Lo que factura un vendedor activo a un cliente de otro no le cuenta a
 * ninguno de los dos: sale en la vista de administración, en su fila propia
 * del ranking (`duenoDeLaVenta`).
 *
 * En Smartbit, lo mismo con el vendedor de la fila (`deVendedor`).
 */
export function delVendedorDesdeLinea(odooUserId: number): OdooDomain {
  return [
    ['partner_id.user_id', '=', odooUserId],
    ['partner_id.parent_id', '=', false],
    ['partner_id.active', '=', true],
    ...comercialQueCuenta(odooUserId, 'move_id.invoice_user_id'),
  ];
}

/** Lo mismo desde la factura (ver `delVendedorDesdeLinea`). */
export function delVendedorDesdeFactura(odooUserId: number): OdooDomain {
  return [
    ['commercial_partner_id.user_id', '=', odooUserId],
    ['commercial_partner_id.parent_id', '=', false],
    ['commercial_partner_id.active', '=', true],
    ...comercialQueCuenta(odooUserId, 'invoice_user_id'),
  ];
}

let cacheActivos: { hasta: number; ids: Promise<ReadonlySet<number>> } | null = null;

/** Los usuarios de Odoo activos: quien no está, ya no vende. Diez minutos en caché. */
export function usuariosActivos(ahora = Date.now()): Promise<ReadonlySet<number>> {
  if (!cacheActivos || cacheActivos.hasta < ahora) {
    const ids = searchRead<{ id: number }>('res.users', [], ['id']).then((us) => new Set(us.map((u) => u.id)) as ReadonlySet<number>);
    cacheActivos = { hasta: ahora + 10 * 60_000, ids };
    ids.catch(() => {
      cacheActivos = null;
    });
  }
  return cacheActivos.ids;
}

/**
 * Si una venta de Smartbit de un cliente de su cartera le cuenta a ese
 * vendedor: la hizo él, o alguien que ya no está o que no se sabe quién es
 * (ver `delVendedorDesdeLinea`). `null`, de cualquiera (la vista de
 * administración). Quien llama ya ha dejado solo los clientes de su cartera.
 */
export function deVendedor(v: Pick<VentaSmartbit, 'vendedorId'>, odooUserId: number | null, activos: ReadonlySet<number>): boolean {
  return odooUserId === null || v.vendedorId === odooUserId || v.vendedorId === null || !activos.has(v.vendedorId);
}

/** Quién se queda una venta en el ranking: un vendedor, o una de estas dos filas. */
export const FUERA_DE_CARTERA = 'fuera';
export const SIN_VENDEDOR = 'sin';

/**
 * El dueño de una venta en la vista de administración, con el mismo criterio
 * que el panel de cada vendedor (`delVendedorDesdeLinea`), para que su fila
 * del ranking sea lo que él ve en su Inicio:
 *
 *   · quien la hizo, si está activo y el cliente es de su cartera;
 *   · si quien la hizo ya no está (o no se sabe), el comercial asignado hoy;
 *   · `FUERA_DE_CARTERA`, si un vendedor activo le vendió a un cliente que no
 *     es suyo; `SIN_VENDEDOR`, si el cliente no tiene comercial.
 *
 * @param asignado el comercial del cliente (`user_id`), o null si no tiene, o
 *   si el cliente está archivado o no es una entidad comercial.
 */
export function duenoDeLaVenta(vendedor: number | null, asignado: number | null, activos: ReadonlySet<number>): number | typeof FUERA_DE_CARTERA | typeof SIN_VENDEDOR {
  if (vendedor !== null && activos.has(vendedor)) return vendedor === asignado ? vendedor : FUERA_DE_CARTERA;
  return asignado ?? SIN_VENDEDOR;
}

function rangoLinea(query: Pick<InvoicingQuery, 'desde' | 'hasta'>): OdooDomain {
  const d: OdooDomain = [];
  if (query.desde) d.push(['invoice_date', '>=', query.desde]);
  if (query.hasta) d.push(['invoice_date', '<=', query.hasta]);
  return d;
}

function redondear(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * La parte de ASTA de una factura, de 0 a 1: lo ASTA sin IVA entre su base
 * imponible. Una factura solo de ASTA es 1; una con un portátil y un tóner, la
 * proporción del tóner. Las notas de crédito tienen las dos cifras negativas.
 */
export function parteAsta(asta: number, baseImponible: number): number {
  if (!baseImponible) return 0;
  return Math.min(1, Math.max(0, asta / baseImponible));
}

/** La parte ASTA de un importe de la factura (el saldo, el total). */
export function saldoAsta(importe: number, asta: number, baseImponible: number): number {
  return importe * parteAsta(asta, baseImponible);
}

/** Lo ASTA (sin IVA, neto, en moneda de la compañía) de cada factura de `ids`. Un `read_group`. */
export async function astaPorFactura(ids: number[]): Promise<Map<number, number>> {
  const r = new Map<number, number>();
  if (ids.length === 0) return r;
  const grupos = await readGroup<{ move_id: [number, string] | false; balance: number }>(
    'account.move.line',
    [...LINEAS_ASTA, ['move_id', 'in', ids]],
    ['balance:sum'],
    ['move_id'],
  );
  for (const g of grupos) if (g.move_id) r.set(g.move_id[0], (r.get(g.move_id[0]) ?? 0) - g.balance);
  return r;
}

/**
 * Lo que se debe de ASTA, por cliente: de cada factura con saldo de
 * `dominioFacturas`, la parte ASTA de su saldo. Solo lee las facturas que deben
 * algo, que son pocas: dos llamadas a Odoo.
 */
export async function saldoAstaPorCliente(dominioFacturas: OdooDomain): Promise<Map<number, number>> {
  const facturas = await searchRead<{ id: number; commercial_partner_id: [number, string] | false; amount_residual_signed: number; amount_untaxed_signed: number }>(
    'account.move',
    [...dominioFacturas, ['amount_residual_signed', '!=', 0]],
    ['id', 'commercial_partner_id', 'amount_residual_signed', 'amount_untaxed_signed'],
  );
  const asta = await astaPorFactura(facturas.map((f) => f.id));
  const r = new Map<number, number>();
  for (const f of facturas) {
    if (!f.commercial_partner_id) continue;
    const id = f.commercial_partner_id[0];
    r.set(id, (r.get(id) ?? 0) + saldoAsta(f.amount_residual_signed, asta.get(f.id) ?? 0, f.amount_untaxed_signed));
  }
  return r;
}

export interface TotalAsta {
  /** Vendido en ASTA, sin IVA, neto de devoluciones. */
  total: number;
  /** La parte ASTA del saldo de las facturas con ASTA (`saldoAstaPorCliente`). */
  porCobrar: number;
  /** Facturas de venta con ASTA (las notas de crédito no son una compra). */
  facturas: number;
}

/**
 * Lo de ASTA de cada cliente, en dos `read_group` en paralelo: lo que vendió un
 * vendedor (`delVendedorDesdeLinea`), o todo con `null` (la vista de
 * administración). Los clientes sin ASTA no salen: el llamante los rellena a cero.
 *
 * Con `conSmartbit`, los ids de la cartera (o la promesa de ellos, para no
 * esperarlos antes de preguntar a Odoo), suma también la historia de
 * Smartbit de cada uno de ellos (`smartbit.service`), la que vendió él: lo
 * vendido y las compras, no el saldo. Sin él, solo Odoo.
 */
export async function totalesAstaDeCartera(
  odooUserId: number | null,
  query: Pick<InvoicingQuery, 'desde' | 'hasta'> & { sede?: number | null } = {},
  conSmartbit?: number[] | Promise<number[]>,
): Promise<Map<number, TotalAsta>> {
  const sede = query.sede ?? null;
  const dominioFacturas: OdooDomain = [
    ['state', '=', 'posted'],
    ['move_type', 'in', [FACTURA, NOTA_DE_CREDITO]],
    FACTURA_CON_ASTA,
    SIN_INTERCOMPANIA,
    ...(odooUserId === null ? [] : delVendedorDesdeFactura(odooUserId)),
    ...rangoLinea(query),
    ...enSede(sede),
  ];
  const [lineas, facturas, saldos, sb] = await Promise.all([
    readGroup<{ partner_id: [number, string] | false; balance: number }>(
      'account.move.line',
      [...LINEAS_ASTA, ...(odooUserId === null ? [] : delVendedorDesdeLinea(odooUserId)), ...rangoLinea(query), ...enSede(sede)],
      ['balance:sum'],
      ['partner_id'],
    ),
    readGroup<{ commercial_partner_id: [number, string] | false; move_type: string | false; __count: number }>(
      'account.move',
      dominioFacturas,
      ['amount_total_signed:sum'],
      ['commercial_partner_id', 'move_type'],
    ),
    saldoAstaPorCliente(dominioFacturas),
    conSmartbit ? Promise.all([smartbit(), conSmartbit]) : null,
  ]);

  const r = new Map<number, TotalAsta>();
  const de = (id: number) => {
    const t = r.get(id) ?? { total: 0, porCobrar: 0, facturas: 0 };
    r.set(id, t);
    return t;
  };
  for (const g of lineas) if (g.partner_id) de(g.partner_id[0]).total += -g.balance;
  for (const g of facturas) {
    if (!g.commercial_partner_id) continue;
    if (g.move_type === FACTURA) de(g.commercial_partner_id[0]).facturas += g.__count;
  }
  for (const [id, saldo] of saldos) de(id).porCobrar += saldo;
  if (sb) {
    const activos = await usuariosActivos();
    for (const [id, ventas] of ventasDeClientes(...sb)) {
      const delRango = ventas.filter((v) => enRango(v, query) && deSede(v, sede) && deVendedor(v, odooUserId, activos));
      if (delRango.length === 0) continue;
      const t = de(id);
      t.total += delRango.reduce((s, v) => s + v.venta, 0);
      t.facturas += compras(delRango).length;
    }
  }
  for (const t of r.values()) {
    t.total = redondear(t.total);
    t.porCobrar = redondear(t.porCobrar);
  }
  return r;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** "2026-07-15" → "julio 2026", como etiqueta Odoo sus grupos por mes (lo que espera `GraficaMensual`). */
function etiquetaMes(fecha: string): string {
  const [y, m] = fecha.split('-').map(Number) as [number, number];
  return `${MESES[m - 1]} ${y}`;
}

/** La inversa de `etiquetaMes`: «mayo 2026» → «2026-05». `null` si no la reconoce. */
export function periodoDeEtiqueta(etiqueta: string): string | null {
  const [mes, anio] = etiqueta.trim().split(' ');
  const i = MESES.indexOf(mes as (typeof MESES)[number]);
  return i >= 0 && /^\d{4}$/.test(anio ?? '') ? `${anio}-${String(i + 1).padStart(2, '0')}` : null;
}

interface FacturaLeida {
  id: number;
  name: string;
  move_type: string;
  invoice_date: string | false;
  payment_state: NonNullable<NonNullable<InvoicingSummary['ultimaFactura']>['estadoPago']> | false;
  amount_total_signed: number;
  amount_residual_signed: number;
  amount_untaxed_signed: number;
}

/**
 * El resumen de la ficha de un cliente, solo ASTA. Misma forma que
 * `getPartnerInvoicingSummary`, para que la ficha no cambie de contrato:
 *
 *   · `totalFacturado`, `ticketPromedio`, `serieMensual` y el `monto` del
 *     desglose y de la última factura: lo ASTA de cada factura;
 *   · `porCobrar` y el `saldo` del desglose: la parte ASTA del saldo de las
 *     facturas con ASTA (`saldoAsta`);
 *   · `cobrado`: la parte ASTA de lo cobrado de esas facturas (su total menos
 *     su saldo), así que el «% cobrado» es `cobrado / (cobrado + porCobrar)`.
 *
 * Con la historia de Smartbit de su RIF (`smartbit.service`): suma a lo
 * vendido, las facturas (cada compra), el ticket y la serie. No al saldo, al
 * desglose por estado de pago ni a `ultimaFactura`, que son de facturas de Odoo.
 *
 * Con `vendedor`, solo lo que le vendió él (`delVendedorDesdeLinea`): lo que ve
 * el vendedor en la ficha, también el saldo de la pestaña «Cobro». Sin él, todo:
 * lo que ven el administrador y el propio cliente.
 *
 * Cuesta 2 RPC: las líneas ASTA agrupadas por factura, y esas facturas.
 */
export async function resumenAstaDeCliente(partnerId: number, query: InvoicingQuery = {}, vendedor: number | null = null): Promise<InvoicingSummary> {
  if (!Number.isInteger(partnerId) || partnerId <= 0) throw new TypeError(`partnerId inválido: ${partnerId}`);

  // Las sucursales cuentan como el cliente, igual que en `buildDomain`.
  const [porFactura, ventasSb] = await Promise.all([
    readGroup<{ move_id: [number, string] | false; balance: number }>(
      'account.move.line',
      [...LINEAS_ASTA, ['move_id.partner_id', 'child_of', partnerId], ...(vendedor === null ? [] : delVendedorDesdeLinea(vendedor)), ...rangoLinea(query)],
      ['balance:sum'],
      ['move_id'],
    ),
    Promise.all([ventasSmartbitDeCliente(partnerId), usuariosActivos()]).then(([vs, activos]) => vs.filter((v) => enRango(v, query) && deVendedor(v, vendedor, activos))),
  ]);
  const astaDe = new Map<number, number>();
  for (const g of porFactura) if (g.move_id) astaDe.set(g.move_id[0], (astaDe.get(g.move_id[0]) ?? 0) - g.balance);

  const facturas = astaDe.size
    ? await searchRead<FacturaLeida>(
        'account.move',
        [['id', 'in', [...astaDe.keys()]]],
        ['id', 'name', 'move_type', 'invoice_date', 'payment_state', 'amount_total_signed', 'amount_residual_signed', 'amount_untaxed_signed'],
      )
    : [];

  let total = 0;
  let porCobrar = 0;
  let totalFacturas = 0;
  let numeroFacturas = 0;
  const porEstado = new Map<string, { monto: number; saldo: number; facturas: number }>();
  const porMes = new Map<string, { inicio: string; monto: number; facturas: number }>();
  let ultima: FacturaLeida | null = null;

  for (const f of facturas) {
    const asta = astaDe.get(f.id) ?? 0;
    const esFactura = f.move_type === FACTURA;
    const saldo = saldoAsta(f.amount_residual_signed, asta, f.amount_untaxed_signed);
    total += asta;
    porCobrar += saldo;
    totalFacturas += saldoAsta(f.amount_total_signed, asta, f.amount_untaxed_signed);
    if (esFactura) numeroFacturas++;

    const estado = f.payment_state || 'desconocido';
    const e = porEstado.get(estado) ?? { monto: 0, saldo: 0, facturas: 0 };
    e.monto += asta;
    e.saldo += saldo;
    if (esFactura) e.facturas++;
    porEstado.set(estado, e);

    if (f.invoice_date) {
      const clave = f.invoice_date.slice(0, 7);
      const m = porMes.get(clave) ?? { inicio: f.invoice_date, monto: 0, facturas: 0 };
      m.monto += asta;
      if (esFactura) m.facturas++;
      porMes.set(clave, m);
    }

    // La última COMPRA: una devolución no lo es.
    if (esFactura && f.invoice_date && (!ultima || !ultima.invoice_date || f.invoice_date > ultima.invoice_date || (f.invoice_date === ultima.invoice_date && f.id > ultima.id))) {
      ultima = f;
    }
  }

  for (const v of ventasSb) {
    total += v.venta;
    const m = porMes.get(v.fecha.slice(0, 7)) ?? { inicio: v.fecha, monto: 0, facturas: 0 };
    m.monto += v.venta;
    porMes.set(v.fecha.slice(0, 7), m);
  }
  for (const c of compras(ventasSb)) {
    numeroFacturas++;
    porMes.get(c.fecha.slice(0, 7))!.facturas++;
  }

  const summary: InvoicingSummary = {
    partnerId,
    currency: 'company',
    totalFacturado: redondear(total),
    porCobrar: redondear(porCobrar),
    cobrado: redondear(totalFacturas - porCobrar),
    numeroFacturas,
    ticketPromedio: numeroFacturas > 0 ? redondear(total / numeroFacturas) : 0,
    desglosePorEstadoDePago: [...porEstado].map(([estado, e]) => ({
      estado: estado as InvoicingSummary['desglosePorEstadoDePago'][number]['estado'],
      monto: redondear(e.monto),
      saldo: redondear(e.saldo),
      facturas: e.facturas,
    })),
    ultimaFactura: ultima
      ? {
          id: ultima.id,
          folio: ultima.name,
          fecha: ultima.invoice_date || null,
          monto: redondear(astaDe.get(ultima.id) ?? 0),
          estadoPago: ultima.payment_state || null,
        }
      : null,
  };

  if (query.incluirSerieMensual) {
    summary.serieMensual = [...porMes]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, m]) => ({ periodo: etiquetaMes(m.inicio), monto: redondear(m.monto), facturas: m.facturas }));
  }

  return summary;
}
