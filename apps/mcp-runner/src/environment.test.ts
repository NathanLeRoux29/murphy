import { describe, expect, it } from 'vitest';

import { serverEnvironment } from './environment.js';

describe('serverEnvironment', () => {
  it('is made from nothing: the paths of its own folder, then its variables alone', () => {
    process.env['MCP_RUNNER_TOKEN'] = 'jeton-du-runner-qui-ne-doit-jamais-passer';
    try {
      expect(serverEnvironment('/work/2', { DICO_CLE: 'secret', AUTRE: '' })).toEqual({
        DICO_CLE: 'secret',
        AUTRE: '',
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: '/work/2',
        TMPDIR: '/work/2/tmp',
        npm_config_cache: '/work/2/.npm',
        npm_config_update_notifier: 'false',
        UV_CACHE_DIR: '/work/2/.cache/uv',
        UV_PYTHON_INSTALL_DIR: '/work/2/.local/share/uv/python',
        NODE_OPTIONS: '--max-old-space-size=384',
      });
    } finally {
      delete process.env['MCP_RUNNER_TOKEN'];
    }
  });

  it('keeps its own paths whatever the variables say', () => {
    const env = serverEnvironment('/work/1', { PATH: '/tmp', HOME: '/' });
    expect(env['PATH']).toBe('/usr/local/bin:/usr/bin:/bin');
    expect(env['HOME']).toBe('/work/1');
  });
});
