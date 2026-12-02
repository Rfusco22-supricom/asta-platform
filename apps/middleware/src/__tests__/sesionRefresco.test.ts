import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetAuthEnvCache } from '../config/authEnv.js';
import { prisma } from '../config/prisma.js';
import { caducaEnDias, emitirSecreto } from '../auth/tokens.js';
import { cerrarSesion, GRACIA_ROTACION_MS, refrescar, RefreshInvalido } from '../services/auth.service.js';

/**
 * La rotación del refresh token, con dos peticiones a la vez.
 *
 * Un navegador que vuelve a una pestaña tras 15 minutos manda varias peticiones
 * con el MISMO refresh token. Antes:
 *
 *   · si llegaban a la vez, las dos rotaban y quedaban dos sesiones vivas;
 *   · si llegaban escalonadas, la segunda se tomaba por robo y se cerraban
 *     TODAS las sesiones de la persona, en todos sus dispositivos.
 *
 * Lo que se mantiene: un token rotado que vuelve PASADO el margen sí es robo.
 * MySQL real, con usuarios `@refresco.local`.
 */

const DOMINIO = '@refresco.local';
let comprobado = false;

async function usuarioConSesion(nombre: string): Promise<{ userId: string; token: string }> {
  const u = await prisma.appUser.create({
    data: { email: `${nombre}${DOMINIO}`, fullName: nombre, role: 'BRONCE', odooPartnerId: 4_200_000_000 + Math.floor(Math.random() * 90_000_000), isActive: true },
  });
  const s = emitirSecreto();
  await prisma.userSession.create({ data: { userId: u.id, refreshTokenHash: s.hash, expiresAt: caducaEnDias(30) } });
  return { userId: u.id, token: s.plaintext };
}

const vivas = (userId: string) => prisma.userSession.count({ where: { userId, revokedAt: null } });

async function motivo(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof RefreshInvalido) return e.motivo;
    throw e;
  }
  return 'entró';
}

beforeAll(async () => {
  process.env.JWT_SECRET ??= 'clave-de-pruebas-con-mas-de-treinta-y-dos-caracteres';
  resetAuthEnvCache();
  if (await prisma.appUser.count({ where: { email: { endsWith: DOMINIO } } })) {
    throw new Error(`Restos de *${DOMINIO} en la base: límpialos a mano.`);
  }
  comprobado = true;
});

afterAll(async () => {
  if (comprobado) {
    const ids = (await prisma.appUser.findMany({ where: { email: { endsWith: DOMINIO } }, select: { id: true } })).map((u) => u.id);
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.appUser.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
});

describe('Refresco de sesión', () => {
  it('dos refrescos A LA VEZ con el mismo token: uno entra, el otro no, y queda UNA sesión', async () => {
    const { userId, token } = await usuarioConSesion('simultaneo');
    const resultados = await Promise.allSettled([refrescar(token), refrescar(token), refrescar(token)]);
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await vivas(userId)).toBe(1);
  });

  it('el token recién rotado que vuelve dentro del margen falla, pero NO cierra las demás sesiones', async () => {
    const { userId, token } = await usuarioConSesion('escalonado');
    const nueva = await refrescar(token);
    expect(await motivo(refrescar(token))).toBe('revocado');
    expect(await vivas(userId)).toBe(1);
    // Y la sesión nueva sigue sirviendo.
    await expect(refrescar(nueva.refreshToken)).resolves.toBeDefined();
  });

  it('pasado el margen, el token rotado SÍ es robo: se cierran todas las sesiones', async () => {
    const { userId, token } = await usuarioConSesion('robo');
    await refrescar(token);
    await prisma.userSession.updateMany({
      where: { userId, revokedReason: 'rotated' },
      data: { revokedAt: new Date(Date.now() - GRACIA_ROTACION_MS - 1_000) },
    });
    expect(await motivo(refrescar(token))).toBe('reuso');
    expect(await vivas(userId)).toBe(0);
  });

  it('cerrar sesión revoca esa sesión y devuelve su id; la segunda vez, nada', async () => {
    const { userId, token } = await usuarioConSesion('salir');
    const id = await cerrarSesion(token);
    expect(id).toEqual(expect.any(String));
    expect(await vivas(userId)).toBe(0);
    expect(await cerrarSesion(token)).toBeNull();
    expect(await motivo(refrescar(token))).toBe('revocado');
  });
});
