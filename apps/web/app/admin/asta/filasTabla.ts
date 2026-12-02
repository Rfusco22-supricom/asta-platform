import type { OportunidadAsta } from '@asta/shared-types';

/**
 * Lo que la tabla ASTA necesita de cada cliente, y nada más.
 *
 * `TablaAsta` es un componente de cliente: todo lo que recibe viaja al
 * navegador en el HTML de la página, se pinte o no. La fila del middleware trae
 * `competencia` (lo que el cliente compra de OTRAS marcas), `cuota` y el id del
 * vendedor, y la regla es enseñar solo montos de ASTA. La tabla solo necesita
 * saber SI compra otras marcas, para el filtro «Nunca han comprado ASTA».
 */
export interface FilaTablaAsta {
  partnerId: number;
  nombre: string;
  vendedorNombre: string | null;
  asta: number;
  compraOtras: boolean;
}

export function filasTablaAsta(filas: OportunidadAsta[], conVendedor: boolean): FilaTablaAsta[] {
  return filas.map((o) => ({
    partnerId: o.partnerId,
    nombre: o.nombre,
    vendedorNombre: conVendedor ? o.vendedorNombre : null,
    asta: o.asta,
    compraOtras: o.competencia > 0,
  }));
}
