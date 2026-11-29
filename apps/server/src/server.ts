import { runServer, startServer } from './start.js';

// Entry point, kept thin: the logic lives in `start.ts`, tested in-process. The
// signal handlers are registered in the same synchronous step as the startup
// begins: a signal received while starting stops the server once it has started.
// Only a signal received while the bundle itself loads, before this code runs,
// keeps Node's default behaviour: the process ends at once, nothing is open yet.
const onSignal = runServer(() => startServer(process.env), {
  exit: (code) => process.exit(code),
  writeError: (message) => process.stderr.write(`${message}\n`),
});
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);
