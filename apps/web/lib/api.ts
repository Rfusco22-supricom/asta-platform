import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  catalogoAstaSchema,
  type CatalogoAsta,
  portfolioRowSchema,
  portfolioMetaSchema,
  actividadCarteraRespuestaSchema,
  impulsaRespuestaSchema,
  type ImpulsaRespuesta,
  type ActividadCartera,
  invoicingSummarySchema,
  clientProfileSchema,
  apiErrorSchema,
  apiKeySummarySchema,
  agentesRespuestaSchema,
  astaRespuestaSchema,
  reporteRespuestaSchema,
  rankingSedeRespuestaSchema,
  semaforoRespuestaSchema,
  type Semaforo,
  type RankingSede,
  facturasDelVendedorRespuestaSchema,
  type FacturasDelVendedor,
  reporteProductosRespuestaSchema,
  type ReporteProductos,
  type ReporteRespuesta,
  hermanosRespuestaSchema,
  revisionRespuestaSchema,
  type RevisionRespuesta,
  porImpresoraRespuestaSchema,
  type PorImpresoraRespuesta,
  loteFabricanteRespuestaSchema,
  type LoteFabricante,
  loteAstaRespuestaSchema,
  type LoteAstaRespuesta,
  kioscosRespuestaSchema,
  type KioscosRespuesta,
  almacenesKioscoRespuestaSchema,
  type AlmacenKiosco,
  codigoRevisionRespuestaSchema,
  type CodigoRevision,
  metricasClienteRespuestaSchema,
  type MetricasCliente,
  resumenSellOutRespuestaSchema,
  porMarcarRespuestaSchema,
  type ResumenSellOut,
  type PorMarcar,
  sellOutEmpresaRespuestaSchema,
  type SellOutEmpresa,
  propuestasPropiasRespuestaSchema,
  type PropuestaPropia,
  estadisticasRecomendadorRespuestaSchema,
  type EstadisticasRecomendador,
  busquedaImpresorasRespuestaSchema,
  type BusquedaImpresorasRespuesta,
  coberturaTopRespuestaSchema,
  type CoberturaTop,
  informeDuplicadosRespuestaSchema,
  type InformeDuplicados,
  calidadDatosRespuestaSchema,
  categoriasAstaRespuestaSchema,
  programaEmpresaRespuestaSchema,
  programaClienteRespuestaSchema,
  cotizacionDetalleRespuestaSchema,
  alertasTableroRespuestaSchema,
  cotizacionesRespuestaSchema,
  type Cotizaciones,
  pedidoSugeridoRespuestaSchema,
  demandaAstaRespuestaSchema,
  ofertaClienteRespuestaSchema,
  facturasClienteRespuestaSchema,
  datosFlyerRespuestaSchema,
  calculadoraRespuestaSchema,
  type Calculadora,
  type DatosFlyer,
  type FacturasCliente,
  type VistaFacturas,
  type OfertaCliente,
  type DemandaAsta,
  pedidosClienteRespuestaSchema,
  type PedidoSugerido,
  type PedidoCliente,
  type EstadoPedidoCliente,
  type EstadoCotizacion,
  type AlertasTablero,
  type CategoriasAsta,
  type ProgramaEmpresa,
  type ProgramaDeCliente,
  type CotizacionDetalle,
  type CalidadDatos,
  type Hermano,
  type OportunidadAsta,
  type Agente,
  type ApiKeySummary,
  type PortfolioRow,
  type PortfolioMeta,
  type InvoicingSummary,
  type ClientProfile,
} from '@asta/shared-types';

/**
 * Cliente del middleware.
 *
 * SOLO SE USA DESDE EL SERVIDOR (Server Components y Route Handlers).
 *
 * Que el navegador no hable nunca con el middleware tiene tres consecuencias
 * que valen la pena:
 *
 *   · El token de sesión no llega al cliente. No hay nada que robar con XSS.
 *   · CORS deja de existir como problema: es una llamada servidor a servidor.
 *   · La URL del middleware no se publica. Solo Next sabe dónde está.
 *
 * Cada respuesta se valida contra el contrato de `@asta/shared-types`. Si el
 * middleware cambia la forma de un endpoint, el panel falla aquí, con un
 * mensaje que dice qué campo, en vez de reventar al pintar con un `undefined`.
 */

const MIDDLEWARE_URL = process.env.MIDDLEWARE_URL ?? 'http://localhost:3001';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * ¿Es esto la excepción que usa Next para redirigir?
 *
 * `redirect()` funciona LANZANDO. Eso choca con las páginas, que envuelven sus
 * llamadas en try/catch para enseñar un aviso decente cuando algo falla: sin
 * esta comprobación, el catch se traga la redirección y el usuario se queda
 * mirando "no se pudo cargar" en vez de ir al login.
 *
 * Se mira el `digest` porque es lo que Next pone en esa excepción; no hay una
 * comprobación pública mejor. Todo catch que envuelva una llamada a la API tiene
 * que empezar por relanzar si esto es true.
 */
export function esRedireccion(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { digest?: unknown }).digest === 'string' &&
    (error as { digest: string }).digest.startsWith('NEXT_REDIRECT')
  );
}

/** Cuando el contrato y la respuesta no coinciden. Es un bug, no un fallo de red. */
export class ContractError extends Error {
  constructor(
    readonly endpoint: string,
    readonly detail: string,
  ) {
    super(`La respuesta de ${endpoint} no cumple el contrato: ${detail}`);
    this.name = 'ContractError';
  }
}

async function request<T extends z.ZodType>(
  path: string,
  schema: T,
  accessToken: string,
): Promise<z.infer<T>> {
  let res: Response;

  try {
    res = await fetch(`${MIDDLEWARE_URL}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      /**
       * SIN caché. Nunca.
       *
       * Empezó como `revalidate: 30` para no repetir la consulta de cartera,
       * que tarda ~2 s. Dos problemas, y el segundo es el grave:
       *
       *   1. Al escribir una nota, `router.refresh()` volvía a pintar la página
       *      con la respuesta cacheada y el vendedor no veía lo que acababa de
       *      guardar. Parecía que se había perdido.
       *
       *   2. La Data Cache de Next se comparte entre TODOS los visitantes del
       *      servidor. Estas respuestas son datos de UN vendedor concreto,
       *      autorizados por su token. Depender de que la clave de caché
       *      incluya la cabecera de autorización para que no se mezclen es
       *      apoyar el aislamiento entre clientes en un detalle de
       *      implementación del framework. Sin RLS detrás (#44), no.
       *
       * Los 2 s de la cartera se pagan. Si algún día molestan, la solución es
       * cachear en el middleware por identidad, no aquí.
       */
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('NETWORK', 'No se pudo contactar con el middleware.', 503);
  }

  const body = await res.json().catch(() => null);

  /*
   * Sesión muerta: al login, no a una pantalla de error.
   *
   * Pasa cuando la sesión se cerró en otro sitio —desde la pantalla de sesiones
   * activas (#52), al cambiar la contraseña, o por detección de reuso del
   * refresh token—. La cookie local sigue existiendo, así que `requireSession()`
   * deja pasar y es el middleware quien rechaza.
   *
   * Antes cada página enseñaba su propio "no se pudo cargar" con un botón de
   * Salir: un callejón sin salida, y encima distinto en cada pantalla. Se
   * resuelve aquí, en el único sitio por el que pasan todas.
   *
   * No se borra la cookie de paso: modificarla desde el render de un Server
   * Component lo prohíbe Next. La siguiente entrada la sobrescribe igualmente.
   */
  if (res.status === 401) redirect('/login?error=cerrada');

  if (!res.ok) {
    const err = apiErrorSchema.safeParse(body);
    if (err.success) throw new ApiError(err.data.error.code, err.data.error.message, res.status);
    throw new ApiError('UNKNOWN', `El middleware devolvió ${res.status}.`, res.status);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ContractError(path, z.prettifyError(parsed.error).slice(0, 300));
  }
  return parsed.data;
}

// ─────────────────────────────────────────────────────────────────────────────

const portfolioSchema = z.object({
  data: z.array(portfolioRowSchema),
  meta: portfolioMetaSchema,
});

export interface Portfolio {
  filas: PortfolioRow[];
  meta: PortfolioMeta;
}

export async function getPortfolio(accessToken: string): Promise<Portfolio> {
  const r = await request('/api/v1/salesperson/portfolio', portfolioSchema, accessToken);
  return { filas: r.data, meta: r.meta };
}

/** «Impulsa a tus clientes»: las sugerencias de la propia cartera (ver `impulsa.ts`). */
export async function getImpulsa(accessToken: string): Promise<ImpulsaRespuesta> {
  return request('/api/v1/salesperson/impulsa', impulsaRespuestaSchema, accessToken);
}

/** Estado, clase ABC y tendencia de cada cliente de la cartera (ver `cartera.ts`). */
export async function getActividadCartera(accessToken: string): Promise<ActividadCartera> {
  return request('/api/v1/salesperson/portfolio/actividad', actividadCarteraRespuestaSchema, accessToken);
}

const invoicingSchema = z.object({
  data: z.object({
    cliente: z.object({
      id: z.number(),
      nombre: z.string().optional(),
      tier: z.string().nullable().optional(),
    }),
    facturacion: invoicingSummarySchema,
  }),
  meta: z.looseObject({}),
});

export interface ClientInvoicing {
  cliente: { id: number; nombre?: string; tier?: string | null };
  facturacion: InvoicingSummary;
}

export interface InvoicingOptions {
  serieMensual?: boolean;
  desde?: string;
  hasta?: string;
}

export async function getClientInvoicing(
  accessToken: string,
  partnerId: number,
  opciones: InvoicingOptions = {},
): Promise<ClientInvoicing> {
  const qs = new URLSearchParams();
  if (opciones.serieMensual) qs.set('incluirSerieMensual', 'true');
  if (opciones.desde) qs.set('desde', opciones.desde);
  if (opciones.hasta) qs.set('hasta', opciones.hasta);

  const sufijo = qs.size > 0 ? `?${qs}` : '';
  const r = await request(
    `/api/v1/salesperson/clients/${partnerId}/invoicing${sufijo}`,
    invoicingSchema,
    accessToken,
  );
  return r.data;
}

// ─────────────────────────────────────────────────────────────────────────────

const profileSchema = z.object({
  data: clientProfileSchema,
  meta: z.looseObject({}),
});

export async function getClientProfile(
  accessToken: string,
  partnerId: number,
  periodo: { desde?: string; hasta?: string } = {},
): Promise<ClientProfile> {
  // «Qué compra» sigue el filtro de fechas de la ficha; la última compra, no.
  const qs = new URLSearchParams();
  if (periodo.desde) qs.set('desde', periodo.desde);
  if (periodo.hasta) qs.set('hasta', periodo.hasta);
  const r = await request(
    `/api/v1/salesperson/clients/${partnerId}/profile${qs.size ? `?${qs}` : ''}`,
    profileSchema,
    accessToken,
  );
  return r.data;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Informe de reconciliación.
 *
 * Se tipa con `looseObject` en vez de reproducir la forma entera: es un informe
 * de operación que va a crecer, y obligar a tocar dos sitios por cada campo
 * nuevo no aporta nada aquí. Los contratos estrictos están donde importan —los
 * datos de negocio que pinta el panel del vendedor.
 */
const reconciliacionSchema = z.object({
  data: z.looseObject({
    generadoEn: z.string(),
    odoo: z.looseObject({ clientesActivos: z.number() }),
    middleware: z.looseObject({
      usuarios: z.number(),
      clientes: z.number(),
      staff: z.number(),
    }),
    sinCuenta: z.looseObject({ total: z.number() }),
    sinCredenciales: z.looseObject({ total: z.number() }),
    huerfanos: z.looseObject({ total: z.number() }),
    desalineados: z.looseObject({ total: z.number() }),
    nuncaSincronizados: z.looseObject({ total: z.number() }),
    duracionMs: z.number(),
  }),
});

export type Reconciliacion = z.infer<typeof reconciliacionSchema>['data'];

export async function getReconciliacion(accessToken: string): Promise<Reconciliacion> {
  const r = await request('/api/v1/admin/reconciliation', reconciliacionSchema, accessToken);
  return r.data;
}

// ─────────────────────────────────────────────────────────────────────────────

const sinAccesoSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      nombre: z.string(),
      role: z.string(),
      invitacionPendiente: z.boolean(),
      // Opcional: un middleware anterior no lo manda.
      emailFijado: z.boolean().default(false),
    }),
  ),
  meta: z.object({
    total: z.number().int().nonnegative(),
    /** Las que cumplen la búsqueda. Sin búsqueda, igual que `total`. */
    coincidencias: z.number().int().nonnegative(),
    mostrados: z.number().int().nonnegative(),
  }),
});

export type CandidatoInvitacion = z.infer<typeof sinAccesoSchema>['data'][number];

export interface SinAcceso {
  filas: CandidatoInvitacion[];
  /** Cuántos hay EN TOTAL, no cuántos se muestran. Ver la nota del servicio. */
  total: number;
  /** Cuántos cumplen la búsqueda. */
  coincidencias: number;
}

export async function getSinAcceso(accessToken: string, limite = 25, busqueda?: string): Promise<SinAcceso> {
  const qs = new URLSearchParams({ limit: String(limite) });
  if (busqueda) qs.set('q', busqueda);
  const r = await request(`/api/v1/admin/users/without-access?${qs}`, sinAccesoSchema, accessToken);
  return { filas: r.data, total: r.meta.total, coincidencias: r.meta.coincidencias };
}

// ─────────────────────────────────────────────────────────────────────────────
// Accesos → Personal: quién del equipo entra al panel y con qué rol
// ─────────────────────────────────────────────────────────────────────────────

const personaConAccesoSchema = z.object({
  appUserId: z.string(),
  nombre: z.string(),
  email: z.string(),
  rol: z.enum(['SUPERADMIN', 'VENDEDOR']),
  odooUserId: z.number().int().nullable(),
});
export type PersonaConAcceso = z.infer<typeof personaConAccesoSchema>;

export async function getPersonal(accessToken: string): Promise<PersonaConAcceso[]> {
  return (await request('/api/v1/admin/personal', z.object({ data: z.array(personaConAccesoSchema) }), accessToken)).data;
}

// ─────────────────────────────────────────────────────────────────────────────

const apiKeysSchema = z.object({
  data: z.array(apiKeySummarySchema),
  meta: z.object({
    total: z.number().int().nonnegative(),
    vivas: z.number().int().nonnegative(),
    maximo: z.number().int().positive(),
  }),
});

export interface MisApiKeys {
  filas: ApiKeySummary[];
  vivas: number;
  maximo: number;
}

/** Las API keys del cliente que pide (issue #28). */
export async function getApiKeys(accessToken: string): Promise<MisApiKeys> {
  const r = await request('/api/v1/account/api-keys', apiKeysSchema, accessToken);
  return { filas: r.data, vivas: r.meta.vivas, maximo: r.meta.maximo };
}

// ─────────────────────────────────────────────────────────────────────────────

export interface Agentes {
  filas: Agente[];
  totales: {
    agentes: number;
    clientes: number;
    facturado: number;
    porCobrar: number;
    sinAcceso: number;
  };
  generadoEn: string;
  duracionMs: number;
}

/** Estadísticas de los agentes de venta (#96). */
export async function getAgentes(accessToken: string, sede: number | null = null): Promise<Agentes> {
  const r = await request(`/api/v1/admin/agentes${consulta(undefined, sede)}`, agentesRespuestaSchema, accessToken);
  const { generadoEn, duracionMs, ...totales } = r.meta;
  return { filas: r.data, totales, generadoEn, duracionMs };
}

// ─────────────────────────────────────────────────────────────────────────────

export interface Asta {
  filas: OportunidadAsta[];
  totales: {
    clientes: number;
    asta: number;
    competencia: number;
    cuota: number;
    sinAsta: number;
    sinAstaImporte: number;
  };
  generadoEn: string;
  duracionMs: number;
}

/**
 * Cuota de ASTA frente a la competencia.
 *
 * Dos rutas distintas y no una con parámetro: la del administrador devuelve
 * toda la empresa, la del vendedor solo su cartera. El alcance lo fija el
 * endpoint, no quien llama.
 */
async function pedirAsta(ruta: string, accessToken: string): Promise<Asta> {
  const r = await request(ruta, astaRespuestaSchema, accessToken);
  const { generadoEn, duracionMs, ...totales } = r.meta;
  return { filas: r.data, totales, generadoEn, duracionMs };
}

export const getAstaEmpresa = (accessToken: string, sede: number | null = null) =>
  pedirAsta(`/api/v1/admin/asta${consulta(undefined, sede)}`, accessToken);
export const getAstaCartera = (accessToken: string) =>
  pedirAsta('/api/v1/salesperson/asta', accessToken);

// ─────────────────────────────────────────────────────────────────────────────

export type Reporte = ReporteRespuesta;

/**
 * Reportes de facturacion.
 *
 * Igual que ASTA: dos rutas, no una con parametro. La del vendedor devuelve
 * `porVendedor: null` porque ni siquiera calcula ese corte, asi que no hay forma
 * de que la pantalla ensene de mas por un fallo de plantilla.
 */
/** `?desde&hasta` si hay rango, y `sede` si no es «todas». */
function consulta(rango?: { desde: string; hasta: string }, sede: number | null = null): string {
  const qs = new URLSearchParams();
  if (rango) {
    qs.set('desde', rango.desde);
    qs.set('hasta', rango.hasta);
  }
  if (sede !== null) qs.set('sede', String(sede));
  const s = qs.toString();
  return s ? `?${s}` : '';
}

async function pedirReporte(
  ruta: string,
  accessToken: string,
  rango?: { desde: string; hasta: string },
  sede: number | null = null,
): Promise<Reporte> {
  return request(`${ruta}${consulta(rango, sede)}`, reporteRespuestaSchema, accessToken);
}

export const getReporteEmpresa = (
  accessToken: string,
  rango?: { desde: string; hasta: string },
  sede: number | null = null,
) => pedirReporte('/api/v1/admin/reportes', accessToken, rango, sede);

/** Las facturas con ASTA de un vendedor en el periodo: el detalle de su fila en el Inicio (administración). */
export async function getFacturasVendedor(
  accessToken: string,
  odooUserId: number,
  rango: { desde: string; hasta: string },
  sede: number | null = null,
): Promise<FacturasDelVendedor> {
  return (await request(`/api/v1/admin/reportes/vendedores/${odooUserId}/facturas${consulta(rango, sede)}`, facturasDelVendedorRespuestaSchema, accessToken)).data;
}

/** El reporte de ASTA de UN vendedor, para su página en Vendedores (administración). */
export const getReporteVendedor = (accessToken: string, odooUserId: number, rango?: { desde: string; hasta: string }) =>
  pedirReporte(`/api/v1/admin/agentes/${odooUserId}/reportes`, accessToken, rango);

/** Su puesto entre los vendedores de su sede en el periodo, sin montos (el spiff de ASTA). */
/** El semáforo de su cartera: impresoras que le compran y si compran su tóner ASTA. */
export async function getSemaforoCartera(accessToken: string, rango: { desde: string; hasta: string }): Promise<Semaforo> {
  return (await request(`/api/v1/salesperson/semaforo${consulta(rango)}`, semaforoRespuestaSchema, accessToken)).data;
}

/** El semáforo de la empresa o de una sede. */
export async function getSemaforoEmpresa(accessToken: string, rango: { desde: string; hasta: string }, sede: number | null = null): Promise<Semaforo> {
  return (await request(`/api/v1/admin/semaforo${consulta(rango, sede)}`, semaforoRespuestaSchema, accessToken)).data;
}

export async function getRankingSede(accessToken: string, rango: { desde: string; hasta: string }): Promise<RankingSede> {
  return (await request(`/api/v1/salesperson/ranking${consulta(rango)}`, rankingSedeRespuestaSchema, accessToken)).data;
}

export const getReporteCartera = (
  accessToken: string,
  rango?: { desde: string; hasta: string },
) => pedirReporte('/api/v1/salesperson/reportes', accessToken, rango);

/** Las categorías de ASTA de todos los clientes y el avance hacia la meta (#131). */
export async function getCategoriasAstaEmpresa(accessToken: string): Promise<CategoriasAsta> {
  return (await request('/api/v1/admin/asta/categorias', categoriasAstaRespuestaSchema, accessToken)).data;
}

/** Las categorías de ASTA de los clientes de la propia cartera. */
export async function getCategoriasAstaCartera(accessToken: string): Promise<CategoriasAsta> {
  return (await request('/api/v1/salesperson/asta/categorias', categoriasAstaRespuestaSchema, accessToken)).data;
}

/** El programa de ASTA de toda la empresa: cómo va cada cliente en el trimestre en curso. */
export async function getProgramaEmpresa(accessToken: string): Promise<ProgramaEmpresa> {
  return (await request('/api/v1/admin/asta/programa', programaEmpresaRespuestaSchema, accessToken)).data;
}

/** Las alertas del tablero de ASTA: ritmo del mes, concentración y cobertura, y tendencia temprana. */
export async function getAlertasTablero(accessToken: string): Promise<AlertasTablero> {
  return (await request('/api/v1/admin/alertas', alertasTableroRespuestaSchema, accessToken)).data;
}

function consultaCotizaciones(rango: { desde: string; hasta: string }, estado: EstadoCotizacion, sede: number | null): string {
  const q = consulta(rango, sede);
  return `${q}${q ? '&' : '?'}estado=${estado}`;
}

/** Las cotizaciones de ASTA de toda la empresa, en un periodo, una sede y un estado. */
export async function getCotizacionesEmpresa(
  accessToken: string,
  rango: { desde: string; hasta: string },
  estado: EstadoCotizacion,
  sede: number | null = null,
  /** Solo las de la cartera de este vendedor (su página en Vendedores). */
  vendedor: number | null = null,
): Promise<Cotizaciones> {
  const q = consultaCotizaciones(rango, estado, sede) + (vendedor ? `&vendedor=${vendedor}` : '');
  return (await request(`/api/v1/admin/cotizaciones${q}`, cotizacionesRespuestaSchema, accessToken)).data;
}

/** Una cotización por dentro: de toda la empresa (administración) o de la propia cartera. */
export async function getCotizacion(accessToken: string, id: number, alcance: 'empresa' | 'cartera'): Promise<CotizacionDetalle> {
  const ruta = alcance === 'empresa' ? `/api/v1/admin/cotizaciones/${id}` : `/api/v1/salesperson/cotizaciones/${id}`;
  return (await request(ruta, cotizacionDetalleRespuestaSchema, accessToken)).data;
}

/** Las cotizaciones de ASTA de la propia cartera. */
export async function getCotizacionesCartera(accessToken: string, rango: { desde: string; hasta: string }, estado: EstadoCotizacion): Promise<Cotizaciones> {
  return (await request(`/api/v1/salesperson/cotizaciones${consultaCotizaciones(rango, estado, null)}`, cotizacionesRespuestaSchema, accessToken)).data;
}

/** El programa de ASTA de la propia cartera. */
export async function getProgramaCartera(accessToken: string): Promise<ProgramaEmpresa> {
  return (await request('/api/v1/salesperson/asta/programa', programaEmpresaRespuestaSchema, accessToken)).data;
}

/** Los productos ASTA de toda la empresa, por categoría y producto: el inicio del administrador. */
export async function getReporteProductosEmpresa(accessToken: string, rango?: { desde: string; hasta: string }, sede: number | null = null) {
  return request(`/api/v1/admin/reportes/productos${consulta(rango, sede)}`, reporteProductosRespuestaSchema, accessToken);
}

/** Qué compran los clientes de la propia cartera, por categoría y producto. */
export async function getReporteProductos(
  accessToken: string,
  rango?: { desde: string; hasta: string },
): Promise<ReporteProductos> {
  const qs = rango ? `?desde=${rango.desde}&hasta=${rango.hasta}` : '';
  return request(`/api/v1/salesperson/reportes/productos${qs}`, reporteProductosRespuestaSchema, accessToken);
}

// ─────────────────────────────────────────────────────────────────────────────

export interface Duplicados {
  esteRegistro: number;
  total: number;
  hermanos: Hermano[];
}

/** Otros registros del mismo cliente en Odoo (#50). */
export async function getDuplicados(accessToken: string, partnerId: number): Promise<Duplicados> {
  const r = await request(
    `/api/v1/salesperson/clients/${partnerId}/duplicados`,
    hermanosRespuestaSchema,
    accessToken,
  );
  return r.data;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Qué fusiones de clientes duplicados faltan (#50).
 *
 * La fecha viene con el informe porque se sirve de una cache de una hora: la
 * pantalla tiene que poder decir de cuándo es el número, no presentarlo como
 * recién hecho.
 */
export async function getDuplicadosInforme(
  accessToken: string,
): Promise<InformeDuplicados & { generadoEn: string; desdeCache: boolean }> {
  const r = await request('/api/v1/admin/duplicados', informeDuplicadosRespuestaSchema, accessToken);
  return { ...r.data, generadoEn: r.meta.generadoEn, desdeCache: r.meta.desdeCache };
}

/**
 * Qué datos de Odoo están mal y dónde se arreglan.
 *
 * `fresco` salta la cache de diez minutos del middleware: es lo que pide quien
 * acaba de corregir algo en Odoo.
 */
export async function getCalidadDatos(
  accessToken: string,
  fresco = false,
): Promise<CalidadDatos & { generadoEn: string; desdeCache: boolean }> {
  const r = await request(`/api/v1/admin/calidad-datos${fresco ? '?fresco=1' : ''}`, calidadDatosRespuestaSchema, accessToken);
  return { ...r.data, generadoEn: r.meta.generadoEn, desdeCache: r.meta.desdeCache };
}

// ─────────────────────────────────────────────────────────────────────────────

/** Propuestas producto → cartucho para revisar (#56). */
export async function getRevisionCompatibilidades(
  accessToken: string,
  filtro: { estado?: string; marca?: string; q?: string; pagina?: number },
): Promise<RevisionRespuesta> {
  const qs = new URLSearchParams();
  if (filtro.estado) qs.set('estado', filtro.estado);
  if (filtro.marca) qs.set('marca', filtro.marca);
  if (filtro.q) qs.set('q', filtro.q);
  if (filtro.pagina && filtro.pagina > 1) qs.set('pagina', String(filtro.pagina));
  const sufijo = qs.size ? `?${qs.toString()}` : '';
  return request(`/api/v1/admin/compatibilidades/productos${sufijo}`, revisionRespuestaSchema, accessToken);
}

/** «Impresora | Tóners compatibles»: cada impresora con todos sus tóners. */
export async function getPorImpresora(
  accessToken: string,
  filtro: { vista?: string; marca?: string; q?: string; pagina?: number },
): Promise<PorImpresoraRespuesta> {
  const qs = new URLSearchParams();
  if (filtro.vista) qs.set('vista', filtro.vista);
  if (filtro.marca) qs.set('marca', filtro.marca);
  if (filtro.q) qs.set('q', filtro.q);
  if (filtro.pagina && filtro.pagina > 1) qs.set('pagina', String(filtro.pagina));
  const sufijo = qs.size ? `?${qs.toString()}` : '';
  return request(`/api/v1/admin/compatibilidades/por-impresora${sufijo}`, porImpresoraRespuestaSchema, accessToken);
}

/** Lo pendiente de las listas oficiales del fabricante, para validarlo en lote. */
export async function getLoteFabricante(accessToken: string): Promise<LoteFabricante> {
  const r = await request('/api/v1/admin/compatibilidades/lote-fabricante', loteFabricanteRespuestaSchema, accessToken);
  return r.data;
}

/** Los casos claros del tramo producto → cartucho: ASTA con el código exacto en el nombre. */
export async function getLoteAsta(accessToken: string, tipo: 'ASTA' | 'ORIGINAL' = 'ASTA'): Promise<LoteAstaRespuesta> {
  return request(`/api/v1/admin/compatibilidades/productos/lote-asta?tipo=${tipo}`, loteAstaRespuestaSchema, accessToken);
}

/** Las tablets del kiosco dadas de alta (#120). */
export async function getKioscos(accessToken: string): Promise<KioscosRespuesta> {
  return request('/api/v1/admin/kioscos', kioscosRespuestaSchema, accessToken);
}

/** Los almacenes de Odoo, para elegir de cuál es una tablet. */
export async function getAlmacenesKiosco(accessToken: string): Promise<AlmacenKiosco[]> {
  const r = await request('/api/v1/admin/kioscos/almacenes', almacenesKioscoRespuestaSchema, accessToken);
  return r.data;
}

/** El código para los revisores de Apple y Google: si hay uno vigente (nunca el código). */
export async function getCodigoRevision(accessToken: string): Promise<CodigoRevision> {
  const r = await request('/api/v1/admin/kioscos/codigo-revision', codigoRevisionRespuestaSchema, accessToken);
  return r.data;
}

/** «Mis métricas» del cliente con sesión: compras de ASTA, nivel y tablets. */
/**
 * La ruta de una pantalla del cliente: la suya (`/account`, el cliente sale del
 * token) o, con `cliente`, la vista del personal sobre ese cliente
 * (`/vista-cliente/:id`, solo lectura; al vendedor, solo los de su cartera).
 */
export function rutaCliente(ruta: string, cliente?: number | null): string {
  return cliente ? `/api/v1/vista-cliente/${cliente}${ruta}` : `/api/v1/account${ruta}`;
}

export async function getMetricasCliente(accessToken: string, cliente?: number | null): Promise<MetricasCliente> {
  const r = await request(rutaCliente('/metricas', cliente), metricasClienteRespuestaSchema, accessToken);
  return r.data;
}

/** «Mi sell-out» del cliente con sesión. */
export async function getSellOutCliente(accessToken: string, cliente?: number | null): Promise<ResumenSellOut> {
  const r = await request(rutaCliente('/sellout', cliente), resumenSellOutRespuestaSchema, accessToken);
  return r.data;
}

/** «Lo que te vendimos»: lo que el cliente nos compró, lo marcado y lo que le queda. Sin mes, el actual. */
export async function getPorMarcar(accessToken: string, mes?: string, cliente?: number | null): Promise<PorMarcar> {
  const r = await request(rutaCliente(`/sellout/marcar${mes ? `?mes=${encodeURIComponent(mes)}` : ''}`, cliente), porMarcarRespuestaSchema, accessToken);
  return r.data;
}

/** El sell-out de un mes de todos los clientes. Sin mes, el último completo. */
export async function getSellOutEmpresa(accessToken: string, mes?: string): Promise<SellOutEmpresa> {
  const r = await request(`/api/v1/admin/sellout${mes ? `?mes=${encodeURIComponent(mes)}` : ''}`, sellOutEmpresaRespuestaSchema, accessToken);
  return r.data;
}

/** Las tablets de la tienda del cliente con sesión. */
export async function getTabletsPropias(accessToken: string): Promise<KioscosRespuesta> {
  return request('/api/v1/account/tablets', kioscosRespuestaSchema, accessToken);
}

/** Qué buscan los clientes en el recomendador y dónde se pierden ventas (#43). */
export async function getEstadisticasRecomendador(
  accessToken: string,
  rango?: { desde: string; hasta: string },
): Promise<EstadisticasRecomendador> {
  const qs = rango ? `?desde=${rango.desde}&hasta=${rango.hasta}` : '';
  const r = await request(`/api/v1/admin/recomendador/estadisticas${qs}`, estadisticasRecomendadorRespuestaSchema, accessToken);
  return r.data;
}

/** Cuánto del top de ventas puede recomendar ya el kiosco (#56, Fase 4). */
export async function getCoberturaTop(accessToken: string): Promise<CoberturaTop> {
  const r = await request('/api/v1/admin/compatibilidades/cobertura', coberturaTopRespuestaSchema, accessToken);
  return r.data;
}

/** Impresoras que coinciden con un texto, para atarle un alias (#43). */
export async function buscarImpresorasAdmin(accessToken: string, q: string): Promise<BusquedaImpresorasRespuesta> {
  return request(`/api/v1/admin/compatibilidades/impresoras/buscar?q=${encodeURIComponent(q)}`, busquedaImpresorasRespuestaSchema, accessToken);
}

/** Las compatibilidades que ha propuesto el vendedor de la sesión. */
export async function getPropuestasPropias(accessToken: string): Promise<PropuestaPropia[]> {
  const r = await request('/api/v1/salesperson/compatibilidades/propias', propuestasPropiasRespuestaSchema, accessToken);
  return r.data;
}

// ─────────────────────────────────────────────────────────────────────────────

const clientesAdminSchema = z.object({
  data: z.array(z.object({ id: z.number().int().positive(), nombre: z.string(), nivel: z.string() })),
  meta: z.object({ total: z.number().int().nonnegative() }),
});

/** Todos los clientes con cuenta, para la paleta ⌘K del administrador. */
export async function getClientesAdmin(accessToken: string) {
  return (await request('/api/v1/admin/clientes', clientesAdminSchema, accessToken)).data;
}

/** El pedido sugerido de reposición del cliente con sesión. */
export async function getPedidoSugerido(accessToken: string, cliente?: number | null): Promise<PedidoSugerido> {
  return (await request(rutaCliente('/pedido-sugerido', cliente), pedidoSugeridoRespuestaSchema, accessToken)).data;
}

/** Los últimos pedidos que envió el cliente con sesión. */
export async function getPedidosCliente(accessToken: string, cliente?: number | null): Promise<PedidoCliente[]> {
  return (await request(rutaCliente('/pedidos', cliente), pedidosClienteRespuestaSchema, accessToken)).data;
}

/** Los pedidos que envían los clientes: todos (administración) o los de la propia cartera. */
export async function getPedidosParaAtender(accessToken: string, alcance: 'empresa' | 'cartera', estado: EstadoPedidoCliente = 'ENVIADO'): Promise<PedidoCliente[]> {
  const ruta = alcance === 'empresa' ? '/api/v1/admin/pedidos-clientes' : '/api/v1/salesperson/pedidos-clientes';
  return (await request(`${ruta}?estado=${estado}`, pedidosClienteRespuestaSchema, accessToken)).data;
}

/** La demanda no cubierta de ASTA: impresoras buscadas en la aplicación sin producto ASTA. */
export async function getDemandaAsta(accessToken: string, rango: { desde: string; hasta: string }, sede: number | null = null): Promise<DemandaAsta> {
  return (await request(`/api/v1/admin/demanda${consulta(rango, sede)}`, demandaAstaRespuestaSchema, accessToken)).data;
}

/** La próxima mejor oferta para un cliente de la cartera (o cualquiera, para administración). */
export async function getOfertaCliente(accessToken: string, partnerId: number): Promise<OfertaCliente> {
  return (await request(`/api/v1/salesperson/clients/${partnerId}/oferta`, ofertaClienteRespuestaSchema, accessToken)).data;
}

/** El programa de ASTA de un cliente de la cartera (o de cualquiera, para el administrador). */
export async function getProgramaDeCliente(accessToken: string, partnerId: number): Promise<ProgramaDeCliente> {
  return (await request(`/api/v1/salesperson/clients/${partnerId}/programa`, programaClienteRespuestaSchema, accessToken)).data;
}

/** «Mis facturas» del cliente con sesión: lo que debe y sus facturas. */
export async function getFacturasCliente(accessToken: string, vista: VistaFacturas, pagina = 1, cliente?: number | null): Promise<FacturasCliente> {
  return (await request(rutaCliente(`/facturas?vista=${vista}&pagina=${pagina}`, cliente), facturasClienteRespuestaSchema, accessToken)).data;
}

/** Los datos de su tienda y los productos ASTA con foto, para «Mis flyers». */
export async function getDatosFlyer(accessToken: string, cliente?: number | null): Promise<DatosFlyer> {
  return (await request(rutaCliente('/flyers', cliente), datosFlyerRespuestaSchema, accessToken)).data;
}

/** La calculadora de ganancia: parejas ASTA–original con los precios de su tarifa. */
export async function getCalculadora(accessToken: string, cliente?: number | null): Promise<Calculadora> {
  return (await request(rutaCliente('/calculadora', cliente), calculadoraRespuestaSchema, accessToken)).data;
}


/** El catálogo ASTA con los precios de la tarifa de Valencia (solo el personal). */
export async function getCatalogoAsta(accessToken: string): Promise<CatalogoAsta> {
  return (await request('/api/v1/salesperson/catalogo', z.object({ data: catalogoAstaSchema }), accessToken)).data;
}
