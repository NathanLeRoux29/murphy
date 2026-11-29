import { runServer } from '../src/start.js';
import { startE2eServer } from '../test/e2eServer.js';

// The server of the mobile end-to-end flows (Maestro): the real server, on the fake model, with a
// temporary database and a test access code. Never the real model: no `.env` is read. `PORT`
// (3000 by default) is the only setting; it listens on every interface, for the emulator.
const port = Number(process.env['PORT'] ?? 3000);

const onSignal = runServer(
  async () => {
    const server = await startE2eServer({ port });
    process.stdout.write(`Serveur de bout en bout prêt sur le port ${String(server.port)}\n`);
    return server;
  },
  {
    exit: (code) => process.exit(code),
    writeError: (message) => process.stderr.write(`${message}\n`),
  },
);
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);
