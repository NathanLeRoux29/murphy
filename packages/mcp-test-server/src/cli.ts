#!/usr/bin/env node
// Le serveur MCP de test « Notes de test » sur l'entrée et la sortie standard (bin murphy-mcp-test).
//   --fail-without NOM : s'arrête au démarrage, avec « NOM manquante », sans cette variable ;
//   --crash-after N    : s'arrête après N appels d'outils ;
//   --allocate N       : remplit et garde N Mo de mémoire avant de servir (plafond de mémoire).
import { parseArgs, serveNotesStdio } from './stdio.ts';

const options = parseArgs(process.argv.slice(2));
if (options === null) {
  process.stderr.write(
    'Usage : murphy-mcp-test [--fail-without NOM] [--crash-after N] [--allocate N]\n',
  );
  process.exit(2);
}
if (options.failWithout !== undefined && process.env[options.failWithout] === undefined) {
  process.stderr.write(`${options.failWithout} manquante\n`);
  process.exit(1);
}
await serveNotesStdio(options, () => {
  process.exit(1);
});
