// The process that goes through a page: forked by `extractArticle` (extraction.ts), so that a
// page built to be slow or huge never blocks, nor crashes, the server. It always runs from its
// bundle, `dist/extractor.mjs`, its packages included (see tsdown.config.ts): the one file the
// process may read.
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { parse, serialize } from 'parse5';

/** The elements that end a line of text; `br` and table cells are handled on their own. */
const BLOCKS = [
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tr',
  'ul',
].join(',');

/** The part of a DOM element the text extraction uses. */
interface TextNode {
  querySelectorAll(selector: string): Iterable<TextNode>;
  previousElementSibling: unknown;
  before(...nodes: string[]): void;
  after(...nodes: string[]): void;
  replaceWith(...nodes: string[]): void;
  textContent: string | null;
}

/** What the process answers: the raw title and text, cleaned by the server. */
export interface RawArticle {
  title: string;
  text: string;
}

/** What `extractArticle` sends to the process: the page, and how many elements it may hold. */
export interface ExtractJob {
  html: string;
  maxElements: number;
}

/**
 * The main text of an HTML page, found by Readability, or `null` when it has none. parse5 builds
 * the tree as a browser does (implied `<html>`, `<body>`…), linkedom gives Readability its DOM:
 * neither runs a script nor loads a resource. Only text comes out, never HTML.
 */
export function extractRaw(html: string, maxElements: number): RawArticle | null {
  try {
    const { document } = parseHTML(serialize(parse(html)));
    // Counted here: Readability's own `maxElemsToParse` counts `getElementsByTagName('*')`,
    // which linkedom answers with no element, so it would never apply.
    if (document.querySelectorAll('*').length > maxElements) return null;
    const article = new Readability(document, { serializer: textOf }).parse();
    const text = article?.content ?? '';
    return text.trim() === '' ? null : { title: article?.title ?? '', text };
  } catch {
    // A page too deep can overflow the stack of the parser or of Readability.
    return null;
  }
}

/** The text of an element of the article: a line break around each block, cells apart. */
function textOf(node: unknown): string {
  const element = node as TextNode;
  for (const br of element.querySelectorAll('br')) br.replaceWith('\n');
  for (const cell of element.querySelectorAll('td,th')) {
    if (cell.previousElementSibling !== null) cell.before(' | ');
  }
  for (const block of element.querySelectorAll(BLOCKS)) {
    block.before('\n\n');
    block.after('\n\n');
  }
  return element.textContent ?? '';
}

function isJob(data: unknown): data is ExtractJob {
  const job = data as Partial<ExtractJob> | null;
  return typeof job?.html === 'string' && typeof job.maxElements === 'number';
}

// Only when run as the entry of the forked process: a test that imports this module starts
// nothing. One page, one answer, then the process ends.
if (import.meta.main) {
  process.once('message', (job: unknown) => {
    const article = isJob(job) ? extractRaw(job.html, job.maxElements) : null;
    process.send?.(article, () => {
      process.disconnect();
    });
  });
}
