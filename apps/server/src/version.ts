import packageJson from '../package.json' with { type: 'json' };

/**
 * The version of the server, `0.1.N`: computed by `scripts/version.sh` when the image is built and
 * passed to it as `MURPHY_VERSION` (apps/server/Dockerfile). Outside the image, or in an image
 * built without it, the version of the package.json followed by `-dev`.
 */
export function serverVersion(env: NodeJS.ProcessEnv): string {
  const version = env['MURPHY_VERSION']?.trim();
  return version === undefined || version === '' ? `${packageJson.version}-dev` : version;
}
