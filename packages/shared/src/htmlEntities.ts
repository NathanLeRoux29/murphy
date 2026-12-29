import { decode } from 'html-entities';

/**
 * The HTML entities of a text decoded as a browser reads them (`&amp;`, `&eacute;`, `&#39;`…):
 * for the texts of a page the server keeps, a recipe's say, which a page writes encoded. A text
 * without entities stays as it is.
 */
export function decodeHtmlEntities(text: string): string {
  return decode(text, { level: 'html5' });
}
