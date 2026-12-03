import { describe, expect, it } from 'vitest';
import { vieneDeOtroSitio } from './origen';

const panel = 'panel.astavenezuela.com';
const h = (c: Record<string, string>) => new Headers(c);

describe('vieneDeOtroSitio (CSRF en /api/*)', () => {
  it('lo que no cambia nada no se mira', () => {
    for (const m of ['GET', 'HEAD', 'OPTIONS']) {
      expect(vieneDeOtroSitio(m, h({ host: panel, origin: 'https://malo.example' }))).toBe(false);
    }
  });

  it('un POST desde el propio panel pasa, detrás del proxy o sin él', () => {
    expect(vieneDeOtroSitio('POST', h({ host: panel, origin: `https://${panel}` }))).toBe(false);
    expect(vieneDeOtroSitio('POST', h({ host: '0.0.0.0:3000', 'x-forwarded-host': panel, origin: `https://${panel}` }))).toBe(false);
    expect(vieneDeOtroSitio('DELETE', h({ host: 'localhost:3000', origin: 'http://localhost:3000' }))).toBe(false);
  });

  it('un POST desde otra web, o desde un subdominio hermano, no pasa', () => {
    expect(vieneDeOtroSitio('POST', h({ host: panel, origin: 'https://malo.example' }))).toBe(true);
    expect(vieneDeOtroSitio('POST', h({ host: panel, origin: 'https://otro.astavenezuela.com' }))).toBe(true);
    expect(vieneDeOtroSitio('PATCH', h({ host: panel, origin: `https://${panel}.malo.example` }))).toBe(true);
  });

  it('Origin «null» o ilegible no pasa', () => {
    expect(vieneDeOtroSitio('POST', h({ host: panel, origin: 'null' }))).toBe(true);
    expect(vieneDeOtroSitio('POST', h({ host: panel, origin: 'no es una url' }))).toBe(true);
  });

  it('sin Origin decide Sec-Fetch-Site; sin ninguno, no es un navegador y pasa', () => {
    expect(vieneDeOtroSitio('POST', h({ host: panel, 'sec-fetch-site': 'cross-site' }))).toBe(true);
    expect(vieneDeOtroSitio('POST', h({ host: panel, 'sec-fetch-site': 'same-site' }))).toBe(true);
    expect(vieneDeOtroSitio('POST', h({ host: panel, 'sec-fetch-site': 'same-origin' }))).toBe(false);
    expect(vieneDeOtroSitio('POST', h({ host: panel }))).toBe(false);
  });
});
