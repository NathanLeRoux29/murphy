import { runGoogleCommand } from './connect.js';
import { terminalIo } from './terminal.js';

// Entry point of `google:disconnect` (`pnpm google:disconnect` on the PC,
// `node dist/google-disconnect.js` in the image), kept thin: the logic lives in `connect.ts`.
const io = terminalIo();
runGoogleCommand('disconnect', process.env, io).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    io.print('Erreur inattendue : relance la commande.');
    process.exitCode = 1;
  },
);
