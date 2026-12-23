/** Where the programs of a local server are found: Node, npm and npx, uv and uvx, the system. */
const PATH = '/usr/local/bin:/usr/bin:/bin';

/**
 * The environment of a local server, made from nothing: its folder as `HOME`, the caches of npm
 * and uv and its temporary files in it, the memory of Node bounded, then its own variables.
 * Nothing of the runner's environment, its token first, ever goes in. The runner's own entries
 * come last: a variable never replaces them (they are refused before, all the same).
 */
export function serverEnvironment(
  home: string,
  variables: Readonly<Record<string, string>>,
): Record<string, string> {
  return {
    ...variables,
    PATH,
    HOME: home,
    TMPDIR: `${home}/tmp`,
    npm_config_cache: `${home}/.npm`,
    npm_config_update_notifier: 'false',
    UV_CACHE_DIR: `${home}/.cache/uv`,
    UV_PYTHON_INSTALL_DIR: `${home}/.local/share/uv/python`,
    NODE_OPTIONS: '--max-old-space-size=384',
  };
}
