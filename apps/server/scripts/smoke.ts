import { ConfigError, loadConfig } from '../src/config.js';
import {
  formatSmokeReport,
  parseSmokeOptions,
  runSmoke,
  SmokeOptionsError,
} from '../src/llm/probe.js';

const PROBE_TIMEOUT_MS = 40_000;

// Never print an error object: it can carry the model URL, the request or the key.
function fail(): void {
  process.stderr.write('Erreur inattendue pendant le test.\n');
  process.exitCode = 1;
}

process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

try {
  // Read before the configuration: a wrong option sends no request.
  const options = parseSmokeOptions(process.argv.slice(2));
  const { llm } = loadConfig(process.env);
  const results = await runSmoke(llm, { timeoutMs: PROBE_TIMEOUT_MS, ...options });
  process.stdout.write(`${formatSmokeReport(results, llm.model)}\n`);
  process.exitCode = results.streaming.ok ? 0 : 1;
} catch (error) {
  if (error instanceof ConfigError || error instanceof SmokeOptionsError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  } else {
    fail();
  }
}
