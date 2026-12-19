import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Le Dockerfile n'est pas du TypeScript : ce test vérifie son texte. Que l'image se construise et
// que pdftoppm y rende une page se vérifie en la construisant (voir la PR qui l'a ajouté).

const dockerfile = readFileSync(join(import.meta.dirname, '..', 'Dockerfile'), 'utf8');

describe('apps/server/Dockerfile', () => {
  it('installe pdftoppm (poppler-utils) dans l’image finale, pour les PDF scannés', () => {
    const final = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(final).toMatch(/apt-get install -y --no-install-recommends poppler-utils/);
    // Ni liste de paquets ni cache laissés dans l'image.
    expect(final).toMatch(/rm -rf \/var\/lib\/apt\/lists\/\*/);
  });
});
