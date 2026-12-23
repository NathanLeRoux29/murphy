import { defineConfig } from 'tsdown';

/**
 * Le runner en un seul fichier, `dist/runner.mjs`, tous ses paquets dedans : l'image n'a pas de
 * node_modules à elle, seulement Node, npm et uv pour les serveurs locaux.
 */
export default defineConfig({
  name: 'runner',
  entry: { runner: 'src/main.ts' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  fixedExtension: true,
  clean: false,
  dts: false,
  deps: {
    alwaysBundle: [/./],
    onlyBundle: false,
    // Les modules de Node seuls restent importés.
    onlyImport: [],
  },
});
