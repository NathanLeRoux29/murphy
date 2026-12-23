import { describe, expect, it } from 'vitest';

import { loadRunnerConfig } from './config.js';

const TOKEN = 'a'.repeat(31) + 'Z';

describe('loadRunnerConfig', () => {
  it('reads the token, and listens on 0.0.0.0:8090 by default', () => {
    expect(loadRunnerConfig({ MCP_RUNNER_TOKEN: TOKEN })).toEqual({
      token: TOKEN,
      host: '0.0.0.0',
      port: 8090,
    });
    expect(loadRunnerConfig({ MCP_RUNNER_TOKEN: TOKEN, HOST: '127.0.0.1', PORT: '9000' })).toEqual({
      token: TOKEN,
      host: '127.0.0.1',
      port: 9000,
    });
  });

  it.each([
    [{}],
    [{ MCP_RUNNER_TOKEN: 'court' }],
    [{ MCP_RUNNER_TOKEN: `${TOKEN} espace` }],
    [{ MCP_RUNNER_TOKEN: `${TOKEN}é` }],
    [{ MCP_RUNNER_TOKEN: TOKEN, PORT: 'huit' }],
    [{ MCP_RUNNER_TOKEN: TOKEN, PORT: '70000' }],
  ])('refuses %j, never saying the token', (env) => {
    expect(() => loadRunnerConfig(env)).toThrow(/^Configuration invalide : /);
    try {
      loadRunnerConfig(env);
    } catch (error) {
      expect((error as Error).message).not.toContain(TOKEN);
    }
  });
});
