import { Suspense } from 'react';
import Link from 'next/link';
import { MostrarAplicacion } from '@/components/MostrarAplicacion';
import { notFound, redirect } from 'next/navigation';
import type { PaymentState } from '@asta/shared-types';
import { PAYMENT_STATE_LABEL } from '@asta/shared-types';
import { requireSession } from '@/lib/session';
import { nombrePeriodo } from '@/lib/meses';
import { Marco } from '@/components/Marco';
import {
  getClientInvoicing,
  getClientProfile,
  getDuplicados,
  ApiError,
  esRedireccion,
} from '@/lib/api';
import { money, fecha } from '@/lib/formato';
import { Avatar } from '@/components/Avatar';
import { Cifra } from '@/components/Cifras';
import { GraficaMensual } from './GraficaMensual';
import { Actividad, NotasCliente, QueCompra } from './Perfil';
import { Oferta } from './Oferta';
import { BeneficiosFicha } from './BeneficiosFicha';

/**
 * Ficha de cliente.
 *
 * Server Component: el rango de fechas viaja por query string, así que cambiar
 * el filtro es una navegación normal. Sin estado en el cliente, sin JavaScript
 * para esto, y el enlace con un rango aplicado se puede compartir tal cual.
 */

export const dynamic = 'force-dynamic';

const ODOO_URL = process.env.ODOO_URL ?? '';

/**
 * La ficha va en pestañas (reorganización del 2026-11-10): en una sola
 * columna era muy larga y lo de cada día (cifras, qué ofrecerle) quedaba entre
 * lo que se mira de vez en cuando. La pestaña va en la URL, con las fechas: el
 * enlace a una pestaña se puede compartir tal cual.
 */
const PESTANAS = [
  { clave: 'resumen', titulo: 'Resumen' },
  { clave: 'compras', titulo: 'Qué compra' },
  { clave: 'cobro', titulo: 'Cobro' },
  { clave: 'notas', titulo: 'Notas' },
] as const;
type Pestana = (typeof PESTANAS)[number]['clave'];

/** Colores por estado: el saldo pendiente debe cantar a la vista. */
const ESTADO_CLASE: Record<string, string> = {
  paid: 'positive',
  in_payment: 'neutral',
  partial: 'warning',
  not_paid: 'danger',
  reversed: 'neutral',
  invoicing_legacy: 'neutral',
  desconocido: 'neutral',
};

interface Props {
  params: Promise<{ partnerId: string }>;
  searchParams: Promise<{ desde?: string; hasta?: string; pestana?: string }>;
}

export default async function FichaCliente({ params, searchParams }: Props) {
  const sesion = await requireSession();
  const { partnerId: raw } = await params;
  const { desde, hasta, pestana: pedida } = await searchParams;
  const pestana = PESTANAS.some((p) => p.clave === pedida) ? (pedida as Pestana) : 'resumen';

  const partnerId = Number(raw);
  if (!Number.isInteger(partnerId) || partnerId <= 0) notFound();

  let datos;
  let duplicados: Awaited<ReturnType<typeof getDuplicados>> | null = null;
  let perfil = null;
  try {
    // En paralelo: son dos endpoints independientes y encadenarlos duplicaria
    // la espera de una pantalla que ya tarda ~2 s contra Odoo.
    //
    // El perfil se degrada solo: si falla, la ficha sigue mostrando la
    // facturacion, que es lo esencial. Perder el top de productos no justifica
    // dejar al vendedor sin la pantalla entera.
    const [inv, prof, dup] = await Promise.all([
      getClientInvoicing(sesion.accessToken, partnerId, {
        serieMensual: true,
        desde,
        hasta,
      }),
      getClientProfile(sesion.accessToken, partnerId, { desde, hasta }).catch(() => null),
      // Se degrada solo, igual que el perfil: el aviso de duplicados es
      // importante, pero no vale dejar sin ficha a nadie si Odoo tarda.
      getDuplicados(sesion.accessToken, partnerId).catch(() => null),
    ]);
    datos = inv;
    perfil = prof;
    duplicados = dup;
  } catch (error) {
    // `redirect()` funciona lanzando: si no se relanza, el catch se la traga y
    // el usuario ve "no se pudo cargar" en vez de ir al login.
    if (esRedireccion(error)) throw error;
    if (error instanceof ApiError && error.status === 404) notFound();

    // 403: el cliente existe pero no es de este vendedor. Se dice tal cual —
    // ocultarlo detrás de un 404 genérico solo confunde a quien se equivocó de
    // enlace, y el intento ya quedó registrado en audit_logs del middleware.
    const esPermiso = error instanceof ApiError && error.status === 403;

    return (
      <Marco usuario={sesion.usuario} titulo="Cliente">
        <div className="notice error">
          <h2>
            {esPermiso
              ? 'Este cliente no está en tu cartera'
              : 'No se pudieron cargar los datos'}
          </h2>
          <p>{error instanceof Error ? error.message : 'Error inesperado.'}</p>
          <p style={{ marginTop: 12 }}>
            {sesion.usuario.role === 'SUPERADMIN' ? <Link href="/admin/asta">← Volver a clientes</Link> : <Link href="/cartera">← Volver a mi cartera</Link>}
          </p>
        </div>
      </Marco>
    );
  }

  const { cliente, facturacion: f } = datos;
  const nombre = cliente.nombre ?? `Cliente ${partnerId}`;
  // Sobre las facturas con ASTA enteras: `cobrado` y `porCobrar` son de la
  // factura, no de su parte ASTA (ver `ventasAsta.service`).
  const pctCobrado = f.cobrado + f.porCobrar > 0 ? (f.cobrado / (f.cobrado + f.porCobrar)) * 100 : 0;
  const hayFiltro = Boolean(desde || hasta);
  // Sin filtro, las cifras son de siempre; con él, de esas fechas.
  const periodoFicha =
    desde && hasta ? `en ${nombrePeriodo(desde, hasta)}` : desde ? `desde ${fecha(desde)}` : hasta ? `hasta ${fecha(hasta)}` : 'histórico';

  return (
    <Marco usuario={sesion.usuario} titulo={nombre} tituloPrivado>
      {/* La tarjeta del cliente: su avatar, de dónde se llega y la tarifa de Odoo. */}
      <div className="panel ficha-cabeza">
        <Avatar nombre={nombre} tamano="l" />
        <div className="ficha-datos">
          {/* El administrador no tiene cartera: llega desde los reportes. */}
          <div className="crumb">
            {sesion.usuario.role === 'SUPERADMIN' ? <Link href="/admin/asta">Clientes</Link> : <Link href="/cartera">Mi cartera</Link>}{' '}
            <span>/</span> <span data-privado>{nombre}</span>
          </div>
          {/* El nombre ya es el título de la pantalla: aquí no se repite. */}
          <span className="ficha-tarifa">{cliente.tier ?? 'Sin tarifa asignada'}</span>
        </div>
        <div className="ficha-acciones">
          {/* El panel del cliente tal como lo ve él, solo lectura (ver `/api/vista-cliente`):
              el administrador para revisarlo, el vendedor para hacerle la demostración. */}
          {(sesion.usuario.role === 'SUPERADMIN' || sesion.usuario.role === 'VENDEDOR') && (
            <a className="ficha-odoo" href={`/api/vista-cliente?id=${partnerId}&a=/cuenta/metricas`}>
              Ver su panel
            </a>
          )}
          {/* La aplicación ASTA en este dispositivo, para enseñársela en la visita (sin activar una tablet). */}
          {(sesion.usuario.role === 'SUPERADMIN' || sesion.usuario.role === 'VENDEDOR') && <MostrarAplicacion className="ficha-odoo" />}
          {ODOO_URL && (
            <a className="ficha-odoo" href={`${ODOO_URL}/web#id=${partnerId}&model=res.partner&view_type=form`} target="_blank" rel="noopener noreferrer">
              Abrir en Odoo ↗
            </a>
          )}
        </div>
      </div>

      {/*
        ── El número de esta ficha puede estar incompleto (#50) ──────────────

        El 34,5 % de lo facturado en la instancia está repartido entre registros
        duplicados del mismo cliente. Los totales de abajo son EXACTOS para este
        registro y aun así un retrato falso del cliente cuando hay hermanos.

        Va arriba del todo y antes de las cifras a propósito: un aviso debajo de
        los números llega tarde: para entonces ya se ha leído la cifra y se ha
        creído.

        Solo aparece si hay hermanos CON facturación. De los 272 grupos
        duplicados, 133 no distorsionan nada y avisar de ellos sería ruido en
        media cartera.
      */}
      {duplicados && duplicados.hermanos.length > 0 && (
        <div className="notice" style={{ marginBottom: 18 }}>
          <h2>
            Este cliente tiene {duplicados.hermanos.length}{' '}
            {duplicados.hermanos.length === 1 ? 'registro más' : 'registros más'} en Odoo
          </h2>
          <p>
            Lo que ves aquí es <strong>{money(duplicados.esteRegistro)}</strong> de{' '}
            <strong>{money(duplicados.total)}</strong> facturados al cliente real. El resto
            está en:
          </p>
          <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 13.5 }}>
            {duplicados.hermanos.map((h) => (
              <li key={h.partnerId} style={{ marginBottom: 4 }}>
                <strong>{money(h.facturado)}</strong> en {h.facturas}{' '}
                {h.facturas === 1 ? 'factura' : 'facturas'}
                {h.vendedorNombre && (
                  <>
                    {' · cartera de '}
                    <span data-privado>{h.vendedorNombre}</span>
                  </>
                )}
                {ODOO_URL && (
                  <>
                    {' · '}
                    <a
                      className="enlace-accion"
                      href={`${ODOO_URL}/web#id=${h.partnerId}&model=res.partner&view_type=form`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      ver en Odoo
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <nav className="pestanas-reporte" aria-label="Secciones de la ficha">
        {PESTANAS.map((p) => {
          const qs = new URLSearchParams();
          if (p.clave !== 'resumen') qs.set('pestana', p.clave);
          if (desde) qs.set('desde', desde);
          if (hasta) qs.set('hasta', hasta);
          const href = `/cartera/${partnerId}${qs.size ? `?${qs}` : ''}`;
          return (
            <Link key={p.clave} href={href} prefetch={false} className={p.clave === pestana ? 'activa' : undefined} aria-current={p.clave === pestana ? 'page' : undefined}>
              {p.titulo}
            </Link>
          );
        })}
      </nav>

      {/* ── Filtros: no en Notas, que no dependen de fechas ───────────────── */}
      {pestana !== 'notas' && (
        <form className="filtros" method="get">
          {pestana !== 'resumen' && <input type="hidden" name="pestana" value={pestana} />}
          <div className="filtro-campo">
            <label htmlFor="desde">Desde</label>
            <input id="desde" name="desde" type="date" className="input" defaultValue={desde ?? ''} />
          </div>
          <div className="filtro-campo">
            <label htmlFor="hasta">Hasta</label>
            <input id="hasta" name="hasta" type="date" className="input" defaultValue={hasta ?? ''} />
          </div>
          <button type="submit" className="btn btn-inline">
            Aplicar
          </button>
          {hayFiltro && (
            <Link href={`/cartera/${partnerId}${pestana !== 'resumen' ? `?pestana=${pestana}` : ''}`} className="btn-link">
              Quitar filtros
            </Link>
          )}
        </form>
      )}

      {hayFiltro && pestana !== 'notas' && (
        <p className="filtro-aviso">
          Mostrando {desde ? `desde ${fecha(desde)}` : 'desde el inicio'}{' '}
          {hasta ? `hasta ${fecha(hasta)}` : 'hasta hoy'}.
        </p>
      )}

      {/* ── Resumen: cifras, actividad, qué ofrecerle y beneficios ────────── */}
      {pestana === 'resumen' && (
        <>
      <section className="stats">
        {/* El criterio, escrito donde se lee el número (#26). */}
        <Cifra
          icono="ventas"
          etiqueta="Vendido en ASTA, sin IVA"
          valor={money(f.totalFacturado)}
          nota={`${periodoFicha} · ${f.numeroFacturas} ${f.numeroFacturas === 1 ? 'factura' : 'facturas'} con ASTA, neto de devoluciones`}
          tendencia={(f.serieMensual ?? []).map((p) => p.monto)}
        />
        <Cifra
          icono="cobrar"
          color="ambar"
          etiqueta="Por cobrar de ASTA"
          valor={money(f.porCobrar)}
          tono={f.porCobrar > 0 ? 'alerta' : undefined}
          nota={f.cobrado + f.porCobrar > 0 ? `la parte ASTA de su saldo · ${pctCobrado.toFixed(0)} % cobrado` : 'sin facturas con ASTA en Odoo'}
        />
        <Cifra icono="ticket" color="violeta" etiqueta="Ticket promedio" valor={money(f.ticketPromedio)} pequena nota={`${periodoFicha} · de ASTA por factura`} />
        <Cifra
          icono="mes"
          color="verde"
          etiqueta="Última compra de ASTA"
          valor={f.ultimaFactura ? money(f.ultimaFactura.monto) : '—'}
          pequena
          nota={
            f.ultimaFactura
              ? `${f.ultimaFactura.folio} · ${fecha(f.ultimaFactura.fecha)}`
              : perfil?.ultimaCompra
                ? `en Smartbit · ${fecha(perfil.ultimaCompra)}`
                : 'nunca ha comprado ASTA'
          }
        />
      </section>

          {perfil && <Actividad perfil={perfil} />}

          <Suspense fallback={<div className="panel dash-esqueleto" style={{ minHeight: 160 }} aria-busy="true" />}>
            <Oferta token={sesion.accessToken} partnerId={partnerId} />
          </Suspense>

          <Suspense fallback={<div className="panel dash-esqueleto" style={{ minHeight: 160 }} aria-busy="true" />}>
            <BeneficiosFicha token={sesion.accessToken} partnerId={partnerId} />
          </Suspense>
        </>
      )}

      {/* ── Qué compra: sus productos y el mes a mes ──────────────────────── */}
      {pestana === 'compras' && (
        <>
          {perfil ? <QueCompra perfil={perfil} conFiltro={hayFiltro} /> : <div className="notice">No se pudo leer qué compra ahora.</div>}
          <section className="panel">
            <h2>ASTA mes a mes</h2>
            <GraficaMensual puntos={f.serieMensual ?? []} />
          </section>
        </>
      )}

      {/* ── Notas del vendedor ────────────────────────────────────────────── */}
      {pestana === 'notas' && (perfil ? <NotasCliente perfil={perfil} /> : <div className="notice">No se pudieron leer las notas ahora.</div>)}

      {/* ── Cobro ─────────────────────────────────────────────────────────── */}
      {pestana === 'cobro' && (
      <section className="panel">
        <h2>Cobro de lo que compró de ASTA</h2>

        {f.desglosePorEstadoDePago.length === 0 ? (
          <div className="empty" style={{ padding: '28px 20px' }}>
            Sin facturas con ASTA en el periodo.
          </div>
        ) : (
          <>
            {/* Una barra proporcional: se entiende antes que la tabla. */}
            <div className="barra-estados" role="presentation">
              {f.desglosePorEstadoDePago
                .filter((d) => d.monto > 0)
                .map((d) => (
                  <div
                    key={d.estado}
                    className={`segmento ${ESTADO_CLASE[d.estado] ?? 'neutral'}`}
                    style={{ flexGrow: d.monto }}
                    title={`${PAYMENT_STATE_LABEL[d.estado as PaymentState]}: ${money(d.monto)}`}
                  />
                ))}
            </div>

            <div className="table-wrap" style={{ border: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Estado</th>
                    <th className="num">ASTA</th>
                    <th className="num">Saldo de ASTA</th>
                    <th className="num">Facturas</th>
                  </tr>
                </thead>
                <tbody>
                  {f.desglosePorEstadoDePago.map((d) => (
                    <tr key={d.estado}>
                      <td>
                        <span className={`punto ${ESTADO_CLASE[d.estado] ?? 'neutral'}`} />
                        {PAYMENT_STATE_LABEL[d.estado as PaymentState] ?? d.estado}
                      </td>
                      <td className="num">{money(d.monto)}</td>
                      <td className={`num ${d.saldo > 0 ? 'debt' : 'zero'}`}>
                        {d.saldo === 0 ? '—' : money(d.saldo)}
                      </td>
                      <td className="num">{d.facturas}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
      )}
    </Marco>
  );
}

