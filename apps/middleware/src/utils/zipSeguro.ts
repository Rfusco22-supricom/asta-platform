import { inflateRawSync } from 'node:zlib';

/**
 * Comprueba cuánto ocupa un ZIP (un .xlsx lo es) DESCOMPRIMIDO, antes de dárselo
 * a una librería que lo abre entero en memoria.
 *
 * ── Por qué ──────────────────────────────────────────────────────────────────
 *
 * El sell-out acepta un Excel de unos 2 MB, y ExcelJS lo descomprime de golpe.
 * Un archivo preparado —megas de ceros comprimen a unos kilobytes— lo convierte
 * en gigas: el proceso se queda sin memoria y con él caen el panel, las tablets
 * y la API. Basta una cuenta de cliente.
 *
 * ── Cómo ─────────────────────────────────────────────────────────────────────
 *
 * Se recorre el directorio central y se descomprime cada entrada con
 * `maxOutputLength`: zlib corta en cuanto se pasa, sin llegar a reservar más.
 * No se fía de los tamaños que declara el ZIP, que el que lo prepara puede
 * falsear: cuenta lo que sale de verdad. Las entradas se leen igual que las lee
 * JSZip (la que usa ExcelJS): desde el directorio central y su cabecera local.
 *
 * ZIP64 y métodos que no sean «guardado» o «deflate» se rechazan: un .xlsx
 * normal no los usa.
 */

export class ZipDemasiadoGrande extends Error {
  constructor() {
    super('El archivo descomprimido es demasiado grande.');
    this.name = 'ZipDemasiadoGrande';
  }
}

export class ZipNoValido extends Error {
  constructor(motivo: string) {
    super(`ZIP no válido: ${motivo}`);
    this.name = 'ZipNoValido';
  }
}

const FIRMA_FIN = 0x06054b50;
const FIRMA_CENTRAL = 0x02014b50;
const FIRMA_LOCAL = 0x04034b50;

function finDelDirectorio(zip: Buffer): number {
  // El registro final mide 22 bytes más un comentario de hasta 65.535.
  const desde = Math.max(0, zip.length - 22 - 0xffff);
  for (let i = zip.length - 22; i >= desde; i--) {
    if (zip.readUInt32LE(i) === FIRMA_FIN) return i;
  }
  throw new ZipNoValido('sin directorio central');
}

export function comprobarTamanoZip(zip: Buffer, maxDescomprimido: number, maxEntradas = 5000): void {
  if (zip.length < 22) throw new ZipNoValido('demasiado corto');
  const fin = finDelDirectorio(zip);
  const entradas = zip.readUInt16LE(fin + 10);
  const inicioCentral = zip.readUInt32LE(fin + 16);
  if (entradas === 0xffff || inicioCentral === 0xffffffff) throw new ZipNoValido('ZIP64');
  if (entradas > maxEntradas) throw new ZipDemasiadoGrande();

  let restante = maxDescomprimido;
  let p = inicioCentral;
  for (let n = 0; n < entradas; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== FIRMA_CENTRAL) throw new ZipNoValido('directorio central roto');
    const metodo = zip.readUInt16LE(p + 10);
    const comprimido = zip.readUInt32LE(p + 20);
    const largoNombre = zip.readUInt16LE(p + 28);
    const largoExtra = zip.readUInt16LE(p + 30);
    const largoComentario = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    if (comprimido === 0xffffffff || local === 0xffffffff) throw new ZipNoValido('ZIP64');
    p += 46 + largoNombre + largoExtra + largoComentario;

    if (local + 30 > zip.length || zip.readUInt32LE(local) !== FIRMA_LOCAL) throw new ZipNoValido('cabecera local rota');
    const datos = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (datos + comprimido > zip.length) throw new ZipNoValido('entrada cortada');
    const trozo = zip.subarray(datos, datos + comprimido);

    let tamano: number;
    if (metodo === 0) {
      tamano = trozo.length;
    } else if (metodo === 8) {
      try {
        // +1: si sale justo `restante`, cabe; si sale uno más, se pasa.
        tamano = inflateRawSync(trozo, { maxOutputLength: restante + 1 }).length;
      } catch (e) {
        if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new ZipDemasiadoGrande();
        throw new ZipNoValido('entrada corrupta');
      }
    } else {
      throw new ZipNoValido(`método de compresión ${metodo}`);
    }
    restante -= tamano;
    if (restante < 0) throw new ZipDemasiadoGrande();
  }
}
