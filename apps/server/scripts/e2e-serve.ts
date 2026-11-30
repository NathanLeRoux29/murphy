import { runServer } from '../src/start.js';
import { startE2eServer } from '../test/e2eServer.js';

// The server of the mobile end-to-end flows (Maestro): the real server, on the fake model, with a
// temporary database and a test access code. Never the real model: no `.env` is read, and only
// `PORT` (3000 by default) and `HOST` (127.0.0.1 by default, which the emulator reaches at
// 10.0.2.2) come from the environment. `HOST=0.0.0.0` opens it to a phone on the local network.
const port = Number(process.env['PORT'] ?? 3000);
const host = process.env['HOST'] ?? '127.0.0.1';

const onSignal = runServer(
  async () => {
    const server = await startE2eServer({ port, host });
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
