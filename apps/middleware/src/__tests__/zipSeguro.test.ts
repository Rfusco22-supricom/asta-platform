import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { comprobarTamanoZip, ZipDemasiadoGrande, ZipNoValido } from '../utils/zipSeguro.js';
import { leerArchivo, MAX_XLSX_DESCOMPRIMIDO } from '../services/sellOut.service.js';

/**
 * Un Excel preparado para agotar la memoria al abrirlo no tumba el proceso.
 *
 * El ZIP se arma aquí a mano —cabecera local, directorio central y registro
 * final— para poder poner dentro lo que haga falta: megas de ceros comprimidos
 * a kilobytes, o un tamaño declarado que miente.
 */

function zip(entradas: Array<{ nombre: string; datos: Buffer; guardado?: boolean; tamanoDeclarado?: number }>): Buffer {
  const locales: Buffer[] = [];
  const centrales: Buffer[] = [];
  let offset = 0;
  for (const e of entradas) {
    const nombre = Buffer.from(e.nombre);
    const comprimido = e.guardado ? e.datos : deflateRawSync(e.datos);
    const metodo = e.guardado ? 0 : 8;
    const tamano = e.tamanoDeclarado ?? e.datos.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(metodo, 8);
    local.writeUInt32LE(crc32(e.datos), 14);
    local.writeUInt32LE(comprimido.length, 18);
    local.writeUInt32LE(tamano, 22);
    local.writeUInt16LE(nombre.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(metodo, 10);
    central.writeUInt32LE(crc32(e.datos), 16);
    central.writeUInt32LE(comprimido.length, 20);
    central.writeUInt32LE(tamano, 24);
    central.writeUInt16LE(nombre.length, 28);
    central.writeUInt32LE(offset, 42);
    locales.push(local, nombre, comprimido);
    centrales.push(central, nombre);
    offset += 30 + nombre.length + comprimido.length;
  }
  const dir = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(entradas.length, 8);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(dir.length, 12);
  fin.writeUInt32LE(offset, 16);
  return Buffer.concat([...locales, dir, fin]);
}

const MB = 1024 * 1024;

describe('comprobarTamanoZip', () => {
  it('deja pasar un ZIP que cabe, comprimido o guardado', () => {
    expect(() =>
      comprobarTamanoZip(zip([{ nombre: 'a.xml', datos: Buffer.alloc(MB) }, { nombre: 'b.xml', datos: Buffer.from('hola'), guardado: true }]), 2 * MB),
    ).not.toThrow();
  });

  it('corta en cuanto lo descomprimido se pasa, aunque comprimido sean kilobytes', () => {
    const bomba = zip([{ nombre: 'xl/worksheets/sheet1.xml', datos: Buffer.alloc(60 * MB) }]);
    expect(bomba.length).toBeLessThan(100 * 1024);
    expect(() => comprobarTamanoZip(bomba, 25 * MB)).toThrow(ZipDemasiadoGrande);
  });

  it('suma todas las entradas: muchas pequeñas que juntas se pasan', () => {
    const muchas = Array.from({ length: 30 }, (_, i) => ({ nombre: `x${i}.xml`, datos: Buffer.alloc(MB) }));
    expect(() => comprobarTamanoZip(zip(muchas), 25 * MB)).toThrow(ZipDemasiadoGrande);
  });

  it('no se fía del tamaño que declara el ZIP', () => {
    const mentiroso = zip([{ nombre: 'a.xml', datos: Buffer.alloc(30 * MB), tamanoDeclarado: 10 }]);
    expect(() => comprobarTamanoZip(mentiroso, 25 * MB)).toThrow(ZipDemasiadoGrande);
  });

  it('lo que no es un ZIP, o está roto, se rechaza sin más', () => {
    expect(() => comprobarTamanoZip(Buffer.from('no es un zip, es texto cualquiera'), MB)).toThrow(ZipNoValido);
    const roto = zip([{ nombre: 'a.xml', datos: Buffer.alloc(1000) }]);
    roto.writeUInt32LE(0, 0); // la cabecera local deja de serlo
    expect(() => comprobarTamanoZip(roto, MB)).toThrow(ZipNoValido);
  });
});

describe('El sell-out con un Excel preparado', () => {
  it('un Excel real de la plantilla sigue entrando', async () => {
    const libro = new ExcelJS.Workbook();
    const hoja = libro.addWorksheet('Sell-out');
    hoja.addRow(['Código', 'Producto', 'Cantidad']);
    for (let i = 0; i < 2000; i++) hoja.addRow([`A-${i}`, `Producto de prueba número ${i}`, i % 7]);
    const datos = Buffer.from(await libro.xlsx.writeBuffer());
    expect(() => comprobarTamanoZip(datos, MAX_XLSX_DESCOMPRIMIDO)).not.toThrow();
    expect(await leerArchivo('ventas.xlsx', datos.toString('base64'))).toHaveLength(2000);
  });

  it('una bomba de descompresión da un error claro, sin llegar a abrirla', async () => {
    const bomba = zip([
      { nombre: '[Content_Types].xml', datos: Buffer.from('<Types/>') },
      { nombre: 'xl/worksheets/sheet1.xml', datos: Buffer.alloc(MAX_XLSX_DESCOMPRIMIDO + MB) },
    ]);
    await expect(leerArchivo('ventas.xlsx', bomba.toString('base64'))).rejects.toThrow(/demasiado grande/);
  });
});
