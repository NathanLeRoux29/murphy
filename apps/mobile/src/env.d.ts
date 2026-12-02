/**
 * Variables of `apps/mobile/.env` (see `.env.example`). Expo writes every `EXPO_PUBLIC_…` value
 * into the app when it is built: none of them is secret.
 */
declare namespace NodeJS {
  interface ProcessEnv {
    /** Server address offered in the Settings while none is saved (`src/settings/defaultServerUrl.ts`). */
    EXPO_PUBLIC_DEFAULT_SERVER_URL?: string;
  }
}
