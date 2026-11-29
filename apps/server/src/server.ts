import { shutdownOnSignal, startServer, startupFailureMessage } from './start.js';

// Entry point, kept thin: the logic lives in `start.ts`, tested in-process.
try {
  const server = await startServer(process.env);
  const onSignal = shutdownOnSignal(server, (code) => process.exit(code));
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
} catch (error) {
  process.stderr.write(`${startupFailureMessage(error)}\n`);
  process.exitCode = 1;
}
