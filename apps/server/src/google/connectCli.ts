import { runGoogleCommand } from './connect.js';
import { terminalIo } from './terminal.js';

// Entry point of `google:connect` (`pnpm google:connect` on the PC, `node dist/google-connect.js`
// in the image), kept thin: the logic lives in `connect.ts`, tested in-process. Never a stack
// trace: an unexpected failure prints one line.
const io = terminalIo();
runGoogleCommand('connect', process.env, io)
  .then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      io.print('Erreur inattendue : relance la commande.');
      process.exitCode = 1;
    },
  )
  .finally(() => {
    // The pasted address is read on the standard input: nothing more to read.
    process.stdin.destroy();
  });
