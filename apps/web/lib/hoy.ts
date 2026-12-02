/**
 * «Hoy» en Caracas.
 *
 * El panel calculaba el día y el mes con `new Date()` leído en UTC. Venezuela
 * va 4 horas por detrás, todo el año (no cambia de hora), así que desde las
 * 20:00 el panel ya vivía en el día siguiente: el último día del mes, el periodo
 * por defecto saltaba al mes nuevo y «vendido en el mes» salía casi a cero; el
 * 31 de diciembre, «Este año» era ya el año nuevo.
 *
 * `ahoraCaracas()` devuelve una fecha desplazada para leerla con los métodos
 * UTC (`getUTCFullYear`, `toISOString`…), que es como la lee el resto del
 * código. No sirve para comparar instantes, solo para saber qué día es allí.
 */
const DESFASE_CARACAS_MS = 4 * 3_600_000;

export function ahoraCaracas(): Date {
  return new Date(Date.now() - DESFASE_CARACAS_MS);
}

/** Hoy en Caracas, `YYYY-MM-DD`. */
export function hoyCaracas(): string {
  return ahoraCaracas().toISOString().slice(0, 10);
}
