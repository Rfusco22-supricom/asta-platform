import { readGroup, searchRead, type OdooDomain } from '../odoo/client.js';
import { cuotaAsta, productosEnCompetencia } from './asta.service.js';
import { FACTURA, NOTA_DE_CREDITO } from './criterioFacturacion.js';
import { carteraDe, mesDelGrupo, mesesDe, totalDeProductos, type RangoFechas, type Reporte } from './reportes.service.js';
import { enSede } from './sede.js';
import { claveCompra, compras, deSede, enRango as enRangoSb, smartbit, ventasDeClientes, type Smartbit, type VentaSmartbit } from './smartbit.service.js';
import { SIN_INTERCOMPANIA } from './intercompania.js';
import {
  FACTURA_CON_ASTA,
  FUERA_DE_CARTERA,
  LINEAS_ASTA,
  SIN_VENDEDOR,
  delVendedorDesdeFactura,
  delVendedorDesdeLinea,
  deVendedor,
  duenoDeLaVenta,
  saldoAsta,
  saldoAstaPorCliente,
  usuariosActivos,
} from './ventasAsta.service.js';
import { idsDeCartera } from './partners.service.js';
import { limpiarEspacios, nombrePersona, type FacturaDelVendedor, type FacturasDelVendedor, type SedeId } from '@asta/shared-types';

/**
 * El reporte SOLO ASTA (ver `ventasAsta.service`), de la cartera de un vendedor
 * o de toda la empresa.
 *
 * Misma forma que `reporte()` para que la pantalla no cambie de contrato, con
 * otro significado en cada cifra:
 *
 *   · `facturado`, la serie y el top de clientes: lo vendido de ASTA, sin IVA,
 *     neto de devoluciones;
 *   · `facturas`: facturas de venta que llevan ASTA;
 *   · `porCobrar`: la parte ASTA del saldo de esas facturas (`saldoAstaPorCliente`);
 *   · `porVendedor` (solo empresa): por el comercial de cada FACTURA
 *     (`invoice_user_id`), el mismo criterio que el panel del vendedor desde
 *     el 11-dic-2026 (`delVendedorDesdeLinea`), así que la fila de cada
 *     vendedor es lo que él ve en su Inicio;
 *   · `asta`: la cuota frente a la competencia, que sigue mirando las otras
 *     marcas porque es la oportunidad (decisión del 5-oct-2026).
 *
 * Con las ventas de Smartbit (`smartbit.service`), lo de antes del
 * 1-abr-2026: suman a lo facturado, la serie, los clientes y las facturas
 * (cada cliente en un día es una compra), no a «por cobrar». En la vista del
 * vendedor, las que hizo él; en `porVendedor`, cada una con quien la hizo.
 * La cuota sigue siendo solo de Odoo: Smartbit trae ASTA, no la competencia, y
 * mezclarlas la inflaría.
 */
async function reporteAsta(odooUserId: number | null, rango: RangoFechas, sede: SedeId | null = null): Promise<Reporte> {
  const t0 = Date.now();
  const deLaEmpresa = odooUserId === null;
  const enRango = [
    ['invoice_date', '>=', rango.desde],
    ['invoice_date', '<=', rango.hasta],
  ] as const;
  const lineas = [...LINEAS_ASTA, ...(deLaEmpresa ? [] : delVendedorDesdeLinea(odooUserId)), ...enRango, ...enSede(sede)];
  const facturasAsta = [
    ['state', '=', 'posted'],
    ['move_type', 'in', [FACTURA, NOTA_DE_CREDITO]],
    FACTURA_CON_ASTA,
    SIN_INTERCOMPANIA,
    ...(deLaEmpresa ? [] : delVendedorDesdeFactura(odooUserId)),
    ...enRango,
    ...enSede(sede),
  ];

  const [lineasPorMes, lineasPorCliente, facturasPorMes, facturasPorCliente, saldoDe, competencia, sb] = await Promise.all([
    readGroup<{ balance: number; __domain?: unknown }>('account.move.line', lineas as never, ['balance:sum'], ['invoice_date:month']),
    readGroup<{ partner_id: [number, string] | false; balance: number }>('account.move.line', lineas as never, ['balance:sum'], ['partner_id']),
    readGroup<{ move_type: string | false; amount_residual_signed: number; __count: number; __domain?: unknown }>(
      'account.move',
      facturasAsta as never,
      ['amount_residual_signed:sum'],
      ['invoice_date:month', 'move_type'],
    ),
    readGroup<{ commercial_partner_id: [number, string] | false; move_type: string | false; amount_residual_signed: number; __count: number }>(
      'account.move',
      facturasAsta as never,
      ['amount_residual_signed:sum'],
      ['commercial_partner_id', 'move_type'],
    ),
    // Lo que se debe de ASTA: la parte ASTA del saldo de cada factura.
    saldoAstaPorCliente(facturasAsta as never),
    // La competencia, como oportunidad: lo que se compró de otras marcas en las
    // categorías donde ASTA tiene producto.
    // De la cartera del vendedor, la que le vendió él (`comercial.ts`): la cuota
    // compara lo suyo con lo suyo.
    (async () =>
      totalDeProductos((await productosEnCompetencia()).otros, rango, deLaEmpresa ? null : await carteraDe(odooUserId), sede, odooUserId))(),
    smartbit(),
  ]);
  const ventasSb = await smartbitDelAlcance(sb, odooUserId, (v) => enRangoSb(v, rango) && deSede(v, sede));

  const monto = new Map<string, number>();
  for (const g of lineasPorMes) {
    const mes = mesDelGrupo(g);
    if (mes) monto.set(mes, (monto.get(mes) ?? 0) - g.balance);
  }
  const nFacturas = new Map<string, number>();
  let porCobrar = 0;
  let facturas = 0;
  for (const saldo of saldoDe.values()) porCobrar += saldo;
  for (const g of facturasPorMes) {
    if (g.move_type !== FACTURA) continue;
    facturas += g.__count;
    const mes = mesDelGrupo(g);
    if (mes) nFacturas.set(mes, (nFacturas.get(mes) ?? 0) + g.__count);
  }
  for (const v of ventasSb) monto.set(v.fecha.slice(0, 7), (monto.get(v.fecha.slice(0, 7)) ?? 0) + v.venta);
  const comprasSb = compras(ventasSb);
  for (const c of comprasSb) {
    facturas++;
    nFacturas.set(c.fecha.slice(0, 7), (nFacturas.get(c.fecha.slice(0, 7)) ?? 0) + 1);
  }

  const facturasDe = new Map<number, number>();
  for (const g of facturasPorCliente) {
    if (!g.commercial_partner_id) continue;
    const id = g.commercial_partner_id[0];
    if (g.move_type === FACTURA) facturasDe.set(id, (facturasDe.get(id) ?? 0) + g.__count);
  }

  // Por cliente: los de Odoo por su id; los de Smartbit, por el cliente de
  // Odoo con su RIF, o por el RIF si no está en Odoo.
  const porCliente = new Map<string, { partnerId: number | null; nombre: string; facturado: number; facturas: number }>();
  for (const g of lineasPorCliente) {
    if (!g.partner_id) continue;
    const [id, nombre] = g.partner_id;
    porCliente.set(`p${id}`, { partnerId: id, nombre: limpiarEspacios(nombre), facturado: -g.balance, facturas: facturasDe.get(id) ?? 0 });
  }
  const claveCliente = (v: VentaSmartbit) => (v.partnerId ? `p${v.partnerId}` : `r${v.rif ?? v.cliente}`);
  const filaSb = (v: VentaSmartbit) => {
    const clave = claveCliente(v);
    const f = porCliente.get(clave) ?? { partnerId: v.partnerId, nombre: v.cliente, facturado: 0, facturas: 0 };
    porCliente.set(clave, f);
    return f;
  };
  for (const v of ventasSb) filaSb(v).facturado += v.venta;
  for (const c of comprasSb) filaSb(c).facturas++;

  const clientes = [...porCliente.values()].map((c) => ({ ...c, facturado: redondear(c.facturado) }));
  const conCompra = new Set([...[...facturasDe.keys()].map((id) => `p${id}`), ...comprasSb.map(claveCliente)]);

  const facturado = clientes.reduce((s, c) => s + c.facturado, 0);
  // La cuota, solo con Odoo (ver arriba).
  const asta = lineasPorCliente.reduce((s, g) => s - g.balance, 0);

  return {
    periodo: { desde: rango.desde, hasta: rango.hasta },
    criterio: { incluyeNotasDeCredito: true, soloContabilizadas: true },
    totales: {
      facturado: redondear(facturado),
      porCobrar: redondear(porCobrar),
      facturas,
      ticketPromedio: facturas > 0 ? redondear(facturado / facturas) : 0,
      // Clientes con al menos una factura con ASTA en el periodo.
      clientes: conCompra.size,
    },
    serieMensual: mesesDe(rango).map((periodo) => ({
      periodo,
      monto: redondear(monto.get(periodo) ?? 0),
      facturas: nFacturas.get(periodo) ?? 0,
    })),
    topClientes: [...clientes].sort((a, b) => b.facturado - a.facturado).slice(0, 15),
    porVendedor: deLaEmpresa ? await porVendedorDeLaEmpresa(lineas as OdooDomain, ventasSb, comprasSb) : null,
    asta: {
      asta: redondear(asta),
      competencia: redondear(competencia),
      cuota: cuotaAsta(asta, competencia),
    },
    generadoEn: new Date().toISOString(),
    duracionMs: Date.now() - t0,
  };
}

/**
 * Las ventas de Smartbit que cuentan: todas, en la vista de administración; las
 * de los clientes de su cartera que le cuentan a él (`deVendedor`), en la de un
 * vendedor. Igual que en Odoo (`delVendedorDesdeLinea`).
 */
async function smartbitDelAlcance(sb: Smartbit, odooUserId: number | null, filtro: (v: VentaSmartbit) => boolean): Promise<VentaSmartbit[]> {
  if (odooUserId === null) return sb.ventas.filter(filtro);
  const [cartera, activos] = await Promise.all([idsDeCartera(odooUserId), usuariosActivos()]);
  const filtradas = { ...sb, ventas: sb.ventas.filter(filtro) };
  return [...ventasDeClientes(filtradas, cartera).values()].flat().filter((v) => deVendedor(v, odooUserId, activos));
}

/** El comercial de cada cliente, para el ranking: null si no tiene, o si no está en ninguna cartera. */
async function asignadosDe(ids: number[]): Promise<Map<number, number | null>> {
  const r = new Map<number, number | null>();
  for (let i = 0; i < ids.length; i += 1000) {
    const filas = await searchRead<{ id: number; user_id: [number, string] | false; active: boolean; parent_id: [number, string] | false }>(
      'res.partner',
      [['id', 'in', ids.slice(i, i + 1000)]],
      ['user_id', 'active', 'parent_id'],
      { context: { active_test: false } },
    );
    // Como `dominioCartera`: un archivado o un contacto no está en ninguna cartera.
    for (const p of filas) r.set(p.id, p.user_id && p.active && !p.parent_id ? p.user_id[0] : null);
  }
  return r;
}

/**
 * Por vendedor, con el criterio del panel de cada uno (`duenoDeLaVenta`): la
 * fila de un vendedor es lo que ve en su Inicio. Lo de Odoo, lo ASTA de las
 * líneas, la parte ASTA del saldo y las facturas de venta; lo de Smartbit, lo
 * vendido y las compras. Dos filas más, sin id: lo que un vendedor le vendió a
 * un cliente que no es suyo, y lo de clientes sin comercial.
 *
 * La línea de factura no tiene el comercial, así que se agrupa por factura y se
 * leen esas facturas y sus clientes: una lectura por cada mil.
 */
async function porVendedorDeLaEmpresa(lineas: OdooDomain, ventasSb: VentaSmartbit[], comprasSb: VentaSmartbit[]): Promise<NonNullable<Reporte['porVendedor']>> {
  const [porDocumento, activos] = await Promise.all([
    readGroup<{ move_id: [number, string] | false; balance: number }>('account.move.line', lineas as never, ['balance:sum'], ['move_id']),
    usuariosActivos(),
  ]);
  const asta = new Map(porDocumento.flatMap((g) => (g.move_id ? [[g.move_id[0], -g.balance] as [number, number]] : [])));
  const ids = [...asta.keys()];
  const documentos: Array<{
    id: number;
    invoice_user_id: [number, string] | false;
    commercial_partner_id: [number, string] | false;
    move_type: string;
    amount_residual_signed: number;
    amount_untaxed_signed: number;
  }> = [];
  for (let i = 0; i < ids.length; i += 1000) {
    documentos.push(
      ...(await searchRead<(typeof documentos)[number]>(
        'account.move',
        [['id', 'in', ids.slice(i, i + 1000)]],
        ['invoice_user_id', 'commercial_partner_id', 'move_type', 'amount_residual_signed', 'amount_untaxed_signed'],
      )),
    );
  }
  const clientes = new Set<number>();
  for (const d of documentos) if (d.commercial_partner_id) clientes.add(d.commercial_partner_id[0]);
  for (const v of ventasSb) if (v.partnerId) clientes.add(v.partnerId);
  const asignado = await asignadosDe([...clientes]);
  const usuarios = await searchRead<{ id: number; name: string }>(
    'res.users',
    [['id', 'in', [...new Set([...asignado.values()].filter((u): u is number => u !== null))]]],
    ['name'],
    { context: { active_test: false } },
  );
  const nombreDe = new Map(usuarios.map((u) => [u.id, nombrePersona(u.name)]));

  const filas = new Map<string, { odooUserId: number | null; nombre: string; facturado: number; porCobrar: number; facturas: number }>();
  const fila = (vendedor: number | null, nombreVendedor: string, cliente: number | null) => {
    const dueno = duenoDeLaVenta(vendedor, cliente === null ? null : (asignado.get(cliente) ?? null), activos);
    const f =
      filas.get(String(dueno)) ??
      (dueno === FUERA_DE_CARTERA
        ? { odooUserId: null, nombre: 'Fuera de su cartera', facturado: 0, porCobrar: 0, facturas: 0 }
        : dueno === SIN_VENDEDOR
          ? { odooUserId: null, nombre: 'Sin vendedor', facturado: 0, porCobrar: 0, facturas: 0 }
          : { odooUserId: dueno, nombre: dueno === vendedor ? nombreVendedor : (nombreDe.get(dueno) ?? nombreVendedor), facturado: 0, porCobrar: 0, facturas: 0 });
    filas.set(String(dueno), f);
    return f;
  };
  for (const d of documentos) {
    const monto = asta.get(d.id) ?? 0;
    const f = fila(
      d.invoice_user_id ? d.invoice_user_id[0] : null,
      d.invoice_user_id ? nombrePersona(d.invoice_user_id[1]) : '',
      d.commercial_partner_id ? d.commercial_partner_id[0] : null,
    );
    f.facturado += monto;
    f.porCobrar += saldoAsta(d.amount_residual_signed, monto, d.amount_untaxed_signed);
    if (d.move_type === FACTURA) f.facturas++;
  }

  const deSb = (v: VentaSmartbit) => fila(v.vendedorId, v.vendedor ? nombrePersona(v.vendedor) : '', v.partnerId);
  for (const v of ventasSb) deSb(v).facturado += v.venta;
  for (const c of comprasSb) deSb(c).facturas++;

  return [...filas.values()]
    .map((f) => ({ ...f, facturado: redondear(f.facturado), porCobrar: redondear(f.porCobrar) }))
    .sort((a, b) => b.facturado - a.facturado);
}

/** El reporte de un vendedor, solo ASTA: lo que vendió él (`delVendedorDesdeLinea`). */
export function reporteAstaDelVendedor(odooUserId: number, rango: RangoFechas): Promise<Reporte> {
  return reporteAsta(odooUserId, rango);
}

/** El reporte de toda la empresa o de una sede, solo ASTA: la vista de administración. */
export function reporteAstaDeLaEmpresa(rango: RangoFechas, sede: SedeId | null = null): Promise<Reporte> {
  return reporteAsta(null, rango, sede);
}

/**
 * Las facturas con ASTA de UN vendedor en el periodo: lo que hay detrás de su
 * fila en el ranking del Inicio (`porVendedorDeLaEmpresa`), con el mismo
 * criterio (`delVendedorDesdeLinea`). De Odoo, cada factura o nota de crédito
 * que le cuenta, con lo ASTA de sus líneas y la parte ASTA de su saldo. De
 * Smartbit, cada compra (un cliente en un día) que le cuenta.
 *
 * Solo montos de ASTA: de una factura con otras marcas sale solo su parte ASTA.
 */
export async function facturasAstaDelVendedor(odooUserId: number, rango: RangoFechas, sede: SedeId | null = null, hoy = new Date()): Promise<FacturasDelVendedor> {
  const lineas = [
    ...LINEAS_ASTA,
    ...delVendedorDesdeLinea(odooUserId),
    ['invoice_date', '>=', rango.desde],
    ['invoice_date', '<=', rango.hasta],
    ...enSede(sede),
  ];
  const [porDocumento, sb, [usuario]] = await Promise.all([
    readGroup<{ move_id: [number, string] | false; balance: number }>('account.move.line', lineas as never, ['balance:sum'], ['move_id']),
    smartbit(),
    searchRead<{ id: number; name: string }>('res.users', [['id', '=', odooUserId]], ['name'], { context: { active_test: false } }),
  ]);

  const asta = new Map(porDocumento.flatMap((g) => (g.move_id ? [[g.move_id[0], -g.balance] as [number, number]] : [])));
  const ids = [...asta.keys()];
  const documentos: Array<{
    id: number;
    name: string;
    invoice_date: string | false;
    invoice_date_due: string | false;
    move_type: string;
    commercial_partner_id: [number, string] | false;
    amount_residual_signed: number;
    amount_untaxed_signed: number;
  }> = [];
  for (let i = 0; i < ids.length; i += 1000) {
    documentos.push(
      ...(await searchRead<(typeof documentos)[number]>(
        'account.move',
        [['id', 'in', ids.slice(i, i + 1000)]],
        ['name', 'invoice_date', 'invoice_date_due', 'move_type', 'commercial_partner_id', 'amount_residual_signed', 'amount_untaxed_signed'],
      )),
    );
  }

  const hoyIso = hoy.toISOString().slice(0, 10);
  const facturas: FacturaDelVendedor[] = documentos.map((d) => {
    const monto = asta.get(d.id) ?? 0;
    const porCobrar = redondear(saldoAsta(d.amount_residual_signed, monto, d.amount_untaxed_signed));
    return {
      id: d.id,
      numero: d.name,
      fecha: d.invoice_date || '',
      tipo: d.move_type === NOTA_DE_CREDITO ? 'nota' : 'factura',
      partnerId: d.commercial_partner_id ? d.commercial_partner_id[0] : null,
      cliente: d.commercial_partner_id ? limpiarEspacios(d.commercial_partner_id[1]) : 'Sin cliente',
      monto: redondear(monto),
      porCobrar,
      vencida: porCobrar > 0 && Boolean(d.invoice_date_due) && d.invoice_date_due! < hoyIso,
    };
  });

  // Smartbit: cada compra (un cliente en un día) suma sus ventas, devoluciones incluidas.
  const delVendedor = await smartbitDelAlcance(sb, odooUserId, (v) => enRangoSb(v, rango) && deSede(v, sede));
  const porCompra = new Map<string, FacturaDelVendedor>();
  for (const v of delVendedor) {
    const k = claveCompra(v);
    const f = porCompra.get(k) ?? {
      id: null,
      numero: null,
      fecha: v.fecha,
      tipo: 'smartbit' as const,
      partnerId: v.partnerId,
      cliente: limpiarEspacios(v.cliente),
      monto: 0,
      porCobrar: 0,
      vencida: false,
    };
    f.monto += v.venta;
    porCompra.set(k, f);
  }
  for (const f of porCompra.values()) if (Math.abs(f.monto) >= 0.005) facturas.push({ ...f, monto: redondear(f.monto) });

  facturas.sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.numero ?? '').localeCompare(a.numero ?? ''));
  const clientes = new Set(facturas.map((f) => (f.partnerId ? `p${f.partnerId}` : `n${f.cliente}`)));
  return {
    odooUserId,
    nombre: usuario ? nombrePersona(usuario.name) : `Vendedor #${odooUserId}`,
    periodo: { desde: rango.desde, hasta: rango.hasta },
    totales: {
      facturado: redondear(facturas.reduce((s, f) => s + f.monto, 0)),
      porCobrar: redondear(facturas.reduce((s, f) => s + f.porCobrar, 0)),
      // Como en el ranking: facturas de venta y compras de Smartbit; una nota de crédito no es una compra.
      facturas: facturas.filter((f) => f.tipo === 'factura' || (f.tipo === 'smartbit' && f.monto > 0)).length,
      notas: facturas.filter((f) => f.tipo === 'nota').length,
      clientes: clientes.size,
    },
    facturas,
  };
}

function redondear(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
