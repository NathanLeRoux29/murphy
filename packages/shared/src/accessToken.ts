/** Minimum length of the access code shared by the server and the app. */
export const ACCESS_TOKEN_MIN_LENGTH = 16;
/** The example value of `.env.example`: a code that starts with it is refused. */
export const ACCESS_TOKEN_PLACEHOLDER = 'remplace-moi';

/** Why an access code is refused. Each side words its own message. */
export type AccessTokenProblem = 'empty' | 'invalid_characters' | 'placeholder' | 'too_short';

const PRINTABLE_ASCII_WITHOUT_SPACE = /^[\x21-\x7e]+$/;

/**
 * The first rule the access code breaks, in the order the server reports them, or `null` when
 * the code is valid. The code itself never appears in the result.
 */
export function accessTokenProblem(token: string): AccessTokenProblem | null {
  if (token === '') return 'empty';
  if (!PRINTABLE_ASCII_WITHOUT_SPACE.test(token)) return 'invalid_characters';
  if (token.startsWith(ACCESS_TOKEN_PLACEHOLDER)) return 'placeholder';
  if (token.length < ACCESS_TOKEN_MIN_LENGTH) return 'too_short';
  return null;
}
