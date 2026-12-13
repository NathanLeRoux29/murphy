import { runExerciseImport } from './command.js';

// Entry point of `exercises:import` (`pnpm exercises:import`, where the sources are), kept thin:
// the logic lives in `command.ts`, tested in-process. Never a stack trace: an unexpected failure
// prints one line.
const print = (line: string) => {
  process.stdout.write(`${line}\n`);
};
runExerciseImport(process.env, print).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    print('Erreur inattendue : relance la commande.');
    process.exitCode = 1;
  },
);
