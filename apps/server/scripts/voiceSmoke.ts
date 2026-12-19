import { ConfigError, loadVoiceConfig } from '../src/config.js';
import {
  formatVoiceSmokeReport,
  parseVoiceSmokeOptions,
  runVoiceSmoke,
  runVoiceSmokeViaMurphy,
  VoiceSmokeOptionsError,
} from '../src/voice/smoke.js';

// A first request may wait for the model to load: a minute at most.
const REQUEST_TIMEOUT_MS = 60_000;

// Never print an error object: it can carry the address of a service.
function fail(): void {
  process.stderr.write('Erreur inattendue pendant la mesure.\n');
  process.exitCode = 1;
}

process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

try {
  // Read before the configuration: a wrong option sends no request.
  const { via, ...options } = parseVoiceSmokeOptions(process.argv.slice(2));
  const accessToken = process.env['ACCESS_TOKEN'] ?? '';
  if (via !== undefined) {
    // Through the routes of a running Murphy, as the app reaches it: its code, never printed.
    if (accessToken === '') {
      process.stderr.write('ACCESS_TOKEN vide : le code d’accès de Murphy est nécessaire.\n');
      process.exitCode = 1;
    } else {
      const { labels, results } = await runVoiceSmokeViaMurphy(
        { url: via, accessToken },
        { timeoutMs: REQUEST_TIMEOUT_MS, ...options },
      );
      process.stdout.write(
        `Par les routes de Murphy :\n${formatVoiceSmokeReport(results, labels)}\n`,
      );
      const runs = [...(results.speech ?? []), ...(results.transcription ?? [])];
      process.exitCode = runs.every((run) => run.ok) ? 0 : 1;
    }
  } else {
    const voice = loadVoiceConfig(process.env);
    if (voice.transcription === null && voice.speech === null) {
      process.stderr.write(
        'Aucun service vocal configuré : renseigner VOICE_STT_URL et/ou VOICE_TTS_URL.\n',
      );
      process.exitCode = 1;
    } else {
      const results = await runVoiceSmoke(voice, { timeoutMs: REQUEST_TIMEOUT_MS, ...options });
      process.stdout.write(`${formatVoiceSmokeReport(results, voice)}\n`);
      const runs = [...(results.speech ?? []), ...(results.transcription ?? [])];
      process.exitCode = runs.every((run) => run.ok) ? 0 : 1;
    }
  }
} catch (error) {
  if (error instanceof ConfigError || error instanceof VoiceSmokeOptionsError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  } else {
    fail();
  }
}
