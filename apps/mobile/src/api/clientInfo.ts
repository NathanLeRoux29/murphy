import {
  APP_VERSION_HEADER,
  clientInfoValueSchema,
  PLATFORM_HEADER,
  type ClientInfo,
} from '@murphy/shared';

/** What `clientInfoOf` reads of React Native's `Platform`. */
interface PlatformInfo {
  OS: string;
  /** The API level on Android (35), the system's version on iOS (`18.2`). */
  Version: number | string;
  /** On Android, `Release`: the system's version as people know it (`15`). */
  constants: object;
}

/** The system's version as people know it: Android's release, not its API level. */
function releaseOf(platform: PlatformInfo): string | undefined {
  if (platform.OS !== 'android') return String(platform.Version);
  const { constants } = platform;
  return 'Release' in constants && typeof constants.Release === 'string'
    ? constants.Release
    : undefined;
}

/**
 * What the app says of itself with each message (#185): its version (`app.config.ts`) and its system
 * (`android 15`). The server puts them in the context of an issue Murphy proposes.
 */
export function clientInfoOf(
  expoConfig: { version?: string } | null | undefined,
  platform: PlatformInfo,
): ClientInfo {
  const version = expoConfig?.version;
  const release = releaseOf(platform);
  return {
    ...(version === undefined ? {} : { appVersion: version }),
    platform: release === undefined ? platform.OS : `${platform.OS} ${release}`,
  };
}

/**
 * Printable ASCII only: Android's HTTP client (OkHttp) refuses any other character in a header,
 * and the message would not be sent.
 */
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/u;

/**
 * The headers that say it: a value the server would not take (`clientInfoValueSchema`), or with
 * any character but printable ASCII, is left out.
 */
export function clientHeaders(info: ClientInfo): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of [
    [APP_VERSION_HEADER, info.appVersion],
    [PLATFORM_HEADER, info.platform],
  ] as const) {
    const parsed = clientInfoValueSchema.safeParse(value);
    if (parsed.success && PRINTABLE_ASCII.test(parsed.data)) headers[name] = parsed.data;
  }
  return headers;
}
