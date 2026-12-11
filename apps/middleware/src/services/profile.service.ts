import { executeKw, readGroup, searchRead, type OdooDomain } from '../odoo/client.js';
import { listarNotas, type Nota } from './notes.service.js';
import { FACTURA, TIPO_FACTURADO_LINEA, plegarPorTipo } from './criterioFacturacion.js';
import { compras, enRango, ventasSmartbitDeCliente } from './smartbit.service.js';
import { dePantalla } from './pantallas.js';
import { FACTURA_CON_ASTA, LINEA_ASTA, delVendedorDesdeFactura, delVendedorDesdeLinea, deVendedor, usuariosActivos } from './ventasAsta.service.js';
import { SIN_INTERCOMPANIA, SIN_INTERCOMPANIA_LINEA } from './intercompania.js';

/**
 * Perfilado del cliente (issue #24).
 *
 * Responde a lo que un vendedor necesita antes de llamar a un cliente: cuánto
 * hace que no compra y qué le suele comprar.
 *
 * ── De dónde sale cada cosa ──────────────────────────────────────────────────
 *
 * La recencia y el top de productos se leen de Odoo en vivo, más la historia
 * de Smartbit del cliente (`smartbit.service`), lo de antes del 1-abr-2026: un
 * producto de Smartbit que no está en Odoo cuenta en el monto y en los
 * distintos, pero no sale en el top, que enlaza a productos de Odoo. Las notas del
 * vendedor salen de MySQL (`client_notes`): son datos operativos del panel, no
 * del ERP.
 *
 * Los tres se piden EN PARALELO. Son dos sistemas distintos y encadenarlos
 * sumaría la latencia de Odoo a la de la base sin necesidad.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Umbrales de inactividad
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A partir de cuántos días sin comprar se considera que un cliente se está
 * enfriando.
 *
 * ATENCIÓN: estos números me los he inventado. Son un punto de partida
 * razonable, no una regla de negocio confirmada — en un negocio de consumibles
 * el ciclo de recompra depende del tipo de cliente, y 60 días puede ser normal
 * para uno y alarmante para otro.
 *
 * Hay que validarlos con el área comercial antes de que el panel empiece a
 * pintar clientes en rojo, o los vendedores aprenderán a ignorar el color.
 */
export const UMBRAL_ATENCION_DIAS = 60;
export const UMBRAL_INACTIVO_DIAS = 120;

export type EstadoRecencia = 'activo' | 'atencion' | 'inactivo' | 'sin_compras';

export function clasificarRecencia(dias: number | null): EstadoRecencia {
  if (dias === null) return 'sin_compras';
  if (dias >= UMBRAL_INACTIVO_DIAS) return 'inactivo';
  if (dias >= UMBRAL_ATENCION_DIAS) return 'atencion';
  return 'activo';
}

// ─────────────────────────────────────────────────────────────────────────────

export interface TopProducto {
  productId: number;
  nombre: string;
  sku: string | null;
  cantidad: number;
  monto: number;
}

export interface ClientProfile {
  partnerId: number;
  /** Días desde la última factura contabilizada. null = nunca ha comprado. */
  diasSinComprar: number | null;
  ultimaCompra: string | null;
  estadoRecencia: EstadoRecencia;
  umbrales: { atencion: number; inactivo: number };
  topProductos: TopProducto[];
  productosDistintos: number;
  /** Suma de `price_subtotal`: SIN impuestos, a diferencia del total facturado. */
  montoEnProductos: number;
  notas: Nota[];
  /**
   * Se conserva aunque ya sea siempre true.
   *
   * Distinguir "este cliente no tiene notas" de "todavía no se pueden guardar"
   * dejó de hacer falta cuando llegó MySQL, pero el campo sigue en el contrato:
   * quitarlo obligaría a tocar el panel para nada, y el día que la base no
   * responda vuelve a significar algo.
   */
  notasDisponibles: boolean;
}

interface LineGroup {
  product_id: [number, string] | false;
  move_type: string | false;
  quantity: number;
  price_subtotal: number;
  __count: number;
}

interface InvoiceRow {
  invoice_date: string | false;
}

/**
 * Separa "[SKU] Nombre del producto" en sus dos partes.
 *
 * Odoo concatena la referencia interna al nombre en el display_name de los
 * many2one. Mostrarlo tal cual en una tabla es ilegible, y el SKU por separado
 * es lo que el vendedor dicta por teléfono.
 */
function partirNombre(display: string): { sku: string | null; nombre: string } {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(display.trim());
  return m ? { sku: m[1], nombre: m[2] || display } : { sku: null, nombre: display };
}

/**
 * Para quién y de qué periodo es el perfil.
 *
 *   · `vendedor`: solo lo que le compró a él (decisión del 11-dic-2026, ver
 *     `delVendedorDesdeLinea`), también la última compra. Sin él, todo: lo que
 *     ven el administrador y el propio cliente.
 *   · `desde`/`hasta`: el periodo de «Qué compra», el filtro de la ficha. La
 *     última compra no lo mira: «cuánto hace que no compra» es hasta hoy.
 */
export interface OpcionesPerfil {
  vendedor?: number | null;
  desde?: string;
  hasta?: string;
}

/** Lo que el perfil lee de Odoo y de Smartbit: todo menos las notas. */
async function leerPerfilDeOdoo(partnerId: number, { vendedor = null, desde, hasta }: OpcionesPerfil) {
  // Las sucursales cuentan como compras del mismo cliente.
  const familia = await executeKw<number[]>('res.partner', 'search', [
    [['id', 'child_of', partnerId]],
  ]);

  const lineasBase: OdooDomain = [
    ['parent_state', '=', 'posted'],
    TIPO_FACTURADO_LINEA,
    ['partner_id', 'in', familia],
    ['display_type', '=', 'product'],
    ['product_id', '!=', false],
    // Solo ASTA: el panel del vendedor es de la marca (ver `ventasAsta.service`).
    LINEA_ASTA,
    // Y sin intercompañía, como las cifras de la cartera (`intercompania.ts`).
    SIN_INTERCOMPANIA_LINEA,
    ...(vendedor === null ? [] : delVendedorDesdeLinea(vendedor)),
  ];
  const delPeriodo: OdooDomain = [...(desde ? [['invoice_date', '>=', desde] as OdooDomain[number]] : []), ...(hasta ? [['invoice_date', '<=', hasta] as OdooDomain[number]] : [])];

  const [grupos, ultimas, ventasSb] = await Promise.all([
    readGroup<LineGroup>(
      'account.move.line',
      [...lineasBase, ...delPeriodo],
      ['quantity:sum', 'price_subtotal:sum'],
      // `move_type` para restar las devoluciones: en las líneas, cantidad e
      // importe vienen en positivo también en las notas de crédito (#26).
      ['product_id', 'move_type'],
    ),
    searchRead<InvoiceRow>(
      'account.move',
      [
        ['partner_id', 'child_of', partnerId],
        // Última COMPRA de ASTA: una devolución no lo es, y una factura sin
        // nada de la marca tampoco cuenta.
        ['move_type', '=', FACTURA],
        ['state', '=', 'posted'],
        FACTURA_CON_ASTA,
        SIN_INTERCOMPANIA,
        ...(vendedor === null ? [] : delVendedorDesdeFactura(vendedor)),
      ],
      ['invoice_date'],
      { limit: 1, order: 'invoice_date desc, id desc' },
    ),
    Promise.all([ventasSmartbitDeCliente(partnerId), usuariosActivos()]).then(([vs, activos]) => vs.filter((v) => deVendedor(v, vendedor, activos))),
  ]);
  return { grupos, ultimas, ventasSb };
}

/**
 * Perfil de un cliente. Cuesta 3 RPC, independientemente de su histórico.
 *
 * OJO con el `display_type`: en Odoo 17 las líneas de factura NO tienen
 * `display_type = false`. Los valores son 'product', 'cogs', 'tax',
 * 'payment_term', 'line_section'... Filtrar por `= false` devuelve cero filas,
 * y filtrar por `!= false` devuelve TODAS, incluidas las de coste e impuestos,
 * que duplicarían los importes. Hay que pedir `= 'product'` explícitamente.
 */
export async function getClientProfile(
  partnerId: number,
  lectorId: string,
  limiteTop = 5,
  opciones: OpcionesPerfil = {},
): Promise<ClientProfile> {
  // En paralelo: Odoo y las notas son sistemas distintos y esperar uno para
  // empezar el otro no tiene sentido.
  const [compras, notas] = await Promise.all([
    perfilDeCompras(partnerId, limiteTop, opciones),
    listarNotas(partnerId, lectorId).catch(() => [] as Nota[]),
  ]);
  return { ...compras, notas, notasDisponibles: true };
}

/**
 * Lo que el cliente compra de ASTA, sin las notas del vendedor: es lo que ve
 * el propio cliente en «Mis métricas», y las notas son del vendedor.
 */
export async function perfilDeCompras(
  partnerId: number,
  limiteTop = 5,
  opciones: OpcionesPerfil = {},
): Promise<Omit<ClientProfile, 'notas' | 'notasDisponibles'>> {
  if (!Number.isInteger(partnerId) || partnerId <= 0) {
    throw new TypeError(`partnerId inválido: ${partnerId}`);
  }

  // Lo de Odoo se guarda un rato (`pantallas.ts`); las notas no, que las
  // escribe el propio vendedor y tiene que verlas al volver.
  const { vendedor = null, desde, hasta } = opciones;
  const { grupos, ultimas, ventasSb } = await dePantalla(`cliente:${partnerId}:perfil:${vendedor ?? 'todos'}:${desde ?? ''}:${hasta ?? ''}`, () =>
    leerPerfilDeOdoo(partnerId, opciones),
  );
  const delPeriodo = ventasSb.filter((v) => enRango(v, { desde, hasta }));

  const nombreProducto = new Map<number, string>();
  for (const g of grupos) if (g.product_id) nombreProducto.set(g.product_id[0], g.product_id[1]);

  // Por producto: los de Odoo por su id; los de Smartbit que no están en Odoo,
  // por su referencia.
  const porProducto = new Map<string, { productId: number | null; sku: string | null; nombre: string; cantidad: number; monto: number }>();
  for (const [id, { sumas }] of plegarPorTipo(grupos, (g) => (g.product_id ? g.product_id[0] : null), ['quantity', 'price_subtotal'], {
    firmar: true,
  })) {
    const { sku, nombre } = partirNombre(nombreProducto.get(id) ?? '');
    porProducto.set(`p${id}`, { productId: id, sku, nombre, cantidad: sumas.quantity, monto: sumas.price_subtotal });
  }
  for (const v of delPeriodo) {
    const clave = v.productId ? `p${v.productId}` : `s${v.sku ?? v.articulo}`;
    const p = porProducto.get(clave) ?? { productId: v.productId, sku: v.sku, nombre: v.articulo, cantidad: 0, monto: 0 };
    p.cantidad += v.unidades;
    p.monto += v.venta;
    porProducto.set(clave, p);
  }
  const netos = [...porProducto.values()].sort((a, b) => b.monto - a.monto);

  const topProductos: TopProducto[] = netos
    .filter((p): p is typeof p & { productId: number } => p.productId !== null)
    .slice(0, limiteTop)
    .map((p) => ({
      productId: p.productId,
      nombre: p.nombre,
      sku: p.sku,
      cantidad: Math.round(p.cantidad * 100) / 100,
      monto: Math.round(p.monto * 100) / 100,
    }));

  // La más reciente de las dos; en la práctica, la de Odoo si la hay, porque
  // Smartbit acaba donde Odoo empieza.
  const ultimaSb = compras(ventasSb).reduce<string | null>((u, c) => (!u || c.fecha > u ? c.fecha : u), null);
  const ultimaOdoo = ultimas[0]?.invoice_date || null;
  const ultimaCompra = ultimaOdoo && (!ultimaSb || ultimaOdoo >= ultimaSb) ? ultimaOdoo : ultimaSb;
  let diasSinComprar: number | null = null;

  if (ultimaCompra) {
    // En UTC y a medianoche: comparar contra la hora local daría un día de más
    // o de menos según cuándo se consulte, y "59 días" vs "60" cambia el color
    // que ve el vendedor.
    const hoy = Date.UTC(
      new Date().getUTCFullYear(),
      new Date().getUTCMonth(),
      new Date().getUTCDate(),
    );
    const fecha = Date.parse(`${ultimaCompra}T00:00:00Z`);
    diasSinComprar = Number.isNaN(fecha)
      ? null
      : Math.max(0, Math.round((hoy - fecha) / 86_400_000));
  }

  return {
    partnerId,
    diasSinComprar,
    ultimaCompra,
    estadoRecencia: clasificarRecencia(diasSinComprar),
    umbrales: { atencion: UMBRAL_ATENCION_DIAS, inactivo: UMBRAL_INACTIVO_DIAS },
    topProductos,
    productosDistintos: netos.length,
    montoEnProductos: Math.round(netos.reduce((s, p) => s + p.monto, 0) * 100) / 100,
  };
}
