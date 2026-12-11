import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { resumenAstaDeCliente, totalesAstaDeCartera } from '../services/ventasAsta.service.js';
import { getPartner, getPartnersBySalesperson } from '../services/partners.service.js';
import { getClientProfile } from '../services/profile.service.js';
import { borrarNota, crearNota } from '../services/notes.service.js';
import { dePantalla } from '../services/pantallas.js';

/**
 * Controlador del módulo de vendedores.
 *
 * AQUÍ YA NO SE AUTORIZA NADA. El rol y la pertenencia del cliente los aplica
 * `autorizar(accion)` en la ruta, guiado por la matriz de `@asta/shared-types`.
 *
 * Sigue en pie el invariante, solo que lo garantiza otra capa: el `partnerId`
 * de la URL es una *petición*, no una autorización. Cuando la acción declara
 * ámbito `partner-propio`, el middleware deja en `req.partnerAutorizado` el
 * cliente ya verificado — si el controlador lo recibe, la comprobación pasó.
 */

const paramsSchema = z.object({
  partnerId: z.coerce.number().int().positive(),
});

const querySchema = z.object({
  desde: z.iso.date().optional(),
  hasta: z.iso.date().optional(),
  incluirSerieMensual: z.coerce.boolean().default(false),
});

/**
 * De quién son las ventas que se enseñan en la ficha de un cliente: las del
 * vendedor que pregunta (decisión del 11-dic-2026, `delVendedorDesdeLinea`), o
 * todas para el SUPERADMIN, que no tiene cartera. Sale del token, nunca de un
 * parámetro: un vendedor no puede pedir las ventas de otro.
 */
function vendedorDeLaFicha(req: Request): number | null {
  return req.identity.role === 'SUPERADMIN' ? null : req.identity.odooUserId;
}

/**
 * GET /api/v1/salesperson/clients/:partnerId/invoicing
 *
 * Devuelve cuánto ha facturado ese cliente, leído en vivo de account.move.
 */
export async function getClientInvoicing(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: { code: 'INVALID_PARTNER_ID', message: 'partnerId inválido' } });
      return;
    }

    const query = querySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({
        error: { code: 'INVALID_QUERY', message: z.prettifyError(query.error) },
      });
      return;
    }

    const { partnerId } = params.data;
    // Ya verificado por `autorizar('cliente.ver')`. Es null solo para SUPERADMIN,
    // que se salta la comprobación de cartera porque no tiene una: entonces se
    // lee aquí, o la ficha le saldría como «Cliente 53088» en vez de con su nombre.
    // Solo ASTA: el panel del vendedor es de la marca (ver `ventasAsta.service`).
    const [partner, resumen] = await Promise.all([
      req.partnerAutorizado ?? getPartner(partnerId),
      // Se guarda un rato por cliente y filtro: ver `pantallas.ts`.
      // Con el vendedor en la clave: la misma ficha da cifras distintas según quién mira.
      dePantalla(`cliente:${partnerId}:facturacion:${vendedorDeLaFicha(req) ?? 'todos'}:${JSON.stringify(query.data)}`, () =>
        resumenAstaDeCliente(partnerId, query.data, vendedorDeLaFicha(req)),
      ),
    ]);

    res.json({
      data: {
        cliente: partner
          ? { id: partner.id, nombre: partner.nombre, tier: partner.tier }
          : { id: partnerId },
        facturacion: resumen,
      },
      meta: {
        fuente: 'odoo:account.move.line',
        criterio:
          vendedorDeLaFicha(req) === null
            ? 'solo líneas ASTA, sin IVA, netas de notas de crédito; por cobrar = saldo de las facturas con ASTA'
            : 'solo líneas ASTA de las facturas de este vendedor, sin IVA, netas de notas de crédito; por cobrar = saldo de esas facturas',
        consultadoEn: new Date().toISOString(),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/salesperson/portfolio
 *
 * Cartera del vendedor con lo vendido en ASTA a cada cliente, para la tabla
 * principal de su dashboard. Cuesta 3 RPC en paralelo, no 3 por cliente.
 */
export async function getPortfolio(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { identity } = req;

    // `autorizar('cartera.ver')` ya garantizó el rol VENDEDOR. El odooUserId
    // puede seguir siendo null si el usuario está mal sincronizado.
    if (identity.odooUserId === null) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'Tu usuario no está vinculado a un vendedor de Odoo. Avisa al administrador.',
        },
      });
      return;
    }

    const query = querySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({
        error: { code: 'INVALID_QUERY', message: z.prettifyError(query.error) },
      });
      return;
    }

    // Solo ASTA (ver `ventasAsta.service`): lo vendido de la marca, sin IVA, y
    // el saldo de las facturas que la llevan, más la historia de Smartbit de
    // cada cliente (`smartbit.service`), que necesita los ids: se le pasa la
    // promesa, y Odoo empieza sin esperarla. Se guarda un rato, por vendedor y
    // filtro: ver `pantallas.ts`.
    const odooUserId = identity.odooUserId;
    const [clientes, totales] = await dePantalla(`vendedor:${odooUserId}:cartera:${JSON.stringify(query.data)}`, () => {
      const pendientes = getPartnersBySalesperson(odooUserId);
      return Promise.all([
        pendientes,
        totalesAstaDeCartera(
          odooUserId,
          query.data,
          pendientes.then((cs) => cs.map((c) => c.id)),
        ),
      ]);
    });

    const filas = clientes.map((cliente) => {
      const t = totales.get(cliente.id) ?? { total: 0, porCobrar: 0, facturas: 0 };
      return {
        id: cliente.id,
        nombre: cliente.nombre,
        email: cliente.email,
        telefono: cliente.telefono,
        tier: cliente.tier,
        tierDerivado: cliente.tierDerivado,
        totalFacturado: t.total,
        porCobrar: t.porCobrar,
        numeroFacturas: t.facturas,
        esCliente: cliente.esCliente,
      };
    });

    filas.sort((a, b) => b.totalFacturado - a.totalFacturado);

    res.json({
      data: filas,
      meta: {
        clientes: filas.length,
        totalCartera: Math.round(filas.reduce((s, f) => s + f.totalFacturado, 0) * 100) / 100,
        porCobrarCartera: Math.round(filas.reduce((s, f) => s + f.porCobrar, 0) * 100) / 100,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/salesperson/clients/:partnerId/profile
 *
 * Recencia y top de productos. Pasa por la MISMA puerta de autorización que la
 * facturación: cualquier endpoint nuevo que no llame a
 * `assertSalespersonOwnsPartner` es una fuga esperando a ocurrir.
 */
export async function getClientProfileHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: { code: 'INVALID_PARTNER_ID', message: 'partnerId inválido' } });
      return;
    }

    const { partnerId } = params.data;
    const query = querySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: { code: 'INVALID_QUERY', message: z.prettifyError(query.error) } });
      return;
    }

    // «Qué compra», del periodo del filtro de la ficha; y del vendedor que pregunta.
    const perfil = await getClientProfile(partnerId, req.identity.appUserId, 5, {
      vendedor: vendedorDeLaFicha(req),
      desde: query.data.desde,
      hasta: query.data.hasta,
    });

    res.json({
      data: perfil,
      meta: {
        fuente: 'odoo:account.move.line',
        criterio: 'subtotales sin impuestos de facturas contabilizadas',
        consultadoEn: new Date().toISOString(),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/salesperson/clients/:partnerId/notes
 *
 * La autorización (rol + que el cliente sea suyo) ya la aplicó
 * `autorizar('cliente.notas.escribir')` en la ruta.
 */
export async function crearNotaHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const params = paramsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: { code: 'INVALID_PARTNER_ID', message: 'partnerId inválido' } });
      return;
    }

    const texto = String(req.body?.texto ?? '');
    const nota = await crearNota(params.data.partnerId, req.identity.appUserId, texto);
    res.status(201).json({ data: nota });
  } catch (error) {
    next(error);
  }
}

/** DELETE /api/v1/salesperson/clients/:partnerId/notes/:notaId */
export async function borrarNotaHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const notaId = String(req.params.notaId ?? '');
    await borrarNota(
      notaId,
      req.identity.appUserId,
      req.identity.role === 'SUPERADMIN',
    );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}
