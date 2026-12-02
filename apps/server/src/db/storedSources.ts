import type { Db } from './client';

/**
 * The addresses of the sources the replies of a conversation cite, as saved with them: the pages
 * `read_page` may open again when the owner asks for "la source 2". Read from the database only,
 * never from the model's text.
 */
export function storedSourceUrls(db: Db, conversationId: string): readonly string[] {
  return db.messages.listSources(conversationId).map(({ url }) => url);
}
