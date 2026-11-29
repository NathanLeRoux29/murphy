import { ConfigError, loadConfig } from '../src/config.js';
import {
  formatSmokeReport,
  probeConsecutiveUserMessages,
  probeStreaming,
  probeToolCalling,
} from '../src/llm/probe.js';

const TIMEOUT_MS = 120_000;

try {
  const { llm } = loadConfig(process.env);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const streaming = await probeStreaming(llm, signal);
  const toolCalling = await probeToolCalling(llm, signal);
  const consecutiveUsers = await probeConsecutiveUserMessages(llm, signal);
  process.stdout.write(
    `${formatSmokeReport({ streaming, toolCalling, consecutiveUsers }, llm.model)}\n`,
  );
  process.exitCode = streaming.ok ? 0 : 1;
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
