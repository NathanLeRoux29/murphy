import { z } from 'zod';

/** The longest French text the server builds for the app to display as is, in code points. */
export const MAX_DISPLAY_TEXT_LENGTH = 200;

/** French text built by the server for the app to display as is: a tool bubble, a card. */
export const displayTextSchema = z.string().trim().min(1).max(MAX_DISPLAY_TEXT_LENGTH);

/**
 * The name of a tool as the server registers it (`web_search`, `read_page`, `datetime`…): lets the
 * app pick an icon. The server always sends it; optional on reading, for the bubbles saved before.
 */
export const toolNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
