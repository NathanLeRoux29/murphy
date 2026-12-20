import { describe, expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };
import { serverVersion } from './version.js';

describe('serverVersion', () => {
  it('rend la version posée au build de l’image (MURPHY_VERSION)', () => {
    expect(serverVersion({ MURPHY_VERSION: '0.1.193' })).toBe('0.1.193');
  });

  it('ignore les blancs autour de la version', () => {
    expect(serverVersion({ MURPHY_VERSION: ' 0.1.193\n' })).toBe('0.1.193');
  });

  it('hors image, retombe sur la version du package.json + « dev »', () => {
    expect(packageJson.version).toBe('0.1.0');
    expect(serverVersion({})).toBe('0.1.0-dev');
  });

  it('retombe aussi sur « dev » quand la variable est vide (image construite sans elle)', () => {
    expect(serverVersion({ MURPHY_VERSION: '  ' })).toBe('0.1.0-dev');
  });
});
