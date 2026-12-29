import { isIP } from 'node:net';
import {
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_MINUTES,
  MAX_RECIPE_PHOTO_BYTES,
  MAX_RECIPE_STEP_LENGTH,
  MAX_RECIPE_STEPS,
  MAX_RECIPE_TITLE_LENGTH,
} from '@murphy/shared';
import type * as Shared from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LocalHttpServer, type Route, startLocalHttpServer } from '../../test/httpServer.js';
import type { ResolvedAddress } from './address.js';
import { type Network, systemNetwork } from './network.js';
import { MAX_PAGE_BYTES } from './pageReader.js';
import { createRecipeReader, recipeFromHtml, type RecipeReader } from './recipe.js';

// How many texts of the page the reader cleans: each one is decoded once.
const decoded = vi.hoisted(() => ({ count: 0 }));
vi.mock('@murphy/shared', async (importOriginal) => {
  const shared = await importOriginal<typeof Shared>();
  return {
    ...shared,
    decodeHtmlEntities: (text: string) => {
      decoded.count += 1;
      return shared.decodeHtmlEntities(text);
    },
  };
});

const PAGE = 'https://exemple-recettes.fr/gratin';

/** A page whose head holds `blocks`, each one a `<script type="application/ld+json">`. */
function page(...blocks: unknown[]): string {
  const scripts = blocks
    .map(
      (block) =>
        `<script type="application/ld+json">${typeof block === 'string' ? block : JSON.stringify(block)}</script>`,
    )
    .join('\n');
  return `<!doctype html><html><head><title>Gratin</title>${scripts}</head><body><p>Texte.</p></body></html>`;
}

const GRATIN = {
  '@context': 'https://schema.org',
  '@type': 'Recipe',
  name: 'Gratin dauphinois',
  recipeYield: '6 personnes',
  prepTime: 'PT20M',
  cookTime: 'PT1H',
  recipeCategory: 'Plat principal',
  recipeIngredient: ['1,2 kg de pommes de terre', '50 cl de crème', 'sel, poivre'],
  recipeInstructions: [
    { '@type': 'HowToStep', text: 'Éplucher les pommes de terre.' },
    { '@type': 'HowToStep', text: 'Cuire 1 h à 180 °C.' },
  ],
  image: 'https://cdn.exemple-recettes.fr/gratin.jpg',
};

describe('recipeFromHtml', () => {
  it('reads the recipe of a JSON-LD block: title, servings, times, kind, ingredients, steps, photo', () => {
    expect(recipeFromHtml(page(GRATIN), PAGE)).toEqual({
      content: {
        title: 'Gratin dauphinois',
        servings: 6,
        prepMinutes: 20,
        cookMinutes: 60,
        category: 'main',
        ingredients: [
          { quantity: 1.2, unit: 'kg', name: 'pommes de terre', detail: null },
          { quantity: 50, unit: 'cl', name: 'crème', detail: null },
          { quantity: null, unit: null, name: 'sel, poivre', detail: null },
        ],
        steps: [
          { text: 'Éplucher les pommes de terre.', durationSeconds: null },
          { text: 'Cuire 1 h à 180 °C.', durationSeconds: 3600 },
        ],
      },
      imageUrl: 'https://cdn.exemple-recettes.fr/gratin.jpg',
    });
  });

  it('finds the recipe in an array, in a @graph, and among other blocks', () => {
    const other = { '@type': 'WebSite', name: 'Exemple' };
    expect(recipeFromHtml(page([other, GRATIN]), PAGE)?.content.title).toBe('Gratin dauphinois');
    expect(
      recipeFromHtml(page({ '@context': 'https://schema.org', '@graph': [other, GRATIN] }), PAGE)
        ?.content.title,
    ).toBe('Gratin dauphinois');
    expect(recipeFromHtml(page(other, GRATIN), PAGE)?.content.title).toBe('Gratin dauphinois');
    expect(
      recipeFromHtml(page({ ...GRATIN, '@type': ['Recipe', 'NewsArticle'] }), PAGE)?.content.title,
    ).toBe('Gratin dauphinois');
    expect(
      recipeFromHtml(page({ ...GRATIN, '@type': 'http://schema.org/Recipe' }), PAGE)?.content.title,
    ).toBe('Gratin dauphinois');
  });

  it('reads the type of the script whatever its case, its quotes or its other attributes', () => {
    const html = `<html><head><SCRIPT data-x="1" TYPE='application/ld+json' nonce=abc>${JSON.stringify(GRATIN)}</script ></head></html>`;
    expect(recipeFromHtml(html, PAGE)?.content.title).toBe('Gratin dauphinois');
    const quoted = `<html><head><script data-x="a>b" data-y='c>d' type="application/ld+json">${JSON.stringify(GRATIN)}</script></head></html>`;
    expect(recipeFromHtml(quoted, PAGE)?.content.title).toBe('Gratin dauphinois');
  });

  it('flattens the sections of the steps, and splits one text of steps by lines', () => {
    const sections = {
      ...GRATIN,
      recipeInstructions: [
        {
          '@type': 'HowToSection',
          name: 'La sauce',
          itemListElement: [
            { '@type': 'HowToStep', text: 'Faire chauffer la crème 5 min.' },
            { '@type': 'HowToStep', name: 'Ail', text: 'Ajouter l’ail.' },
          ],
        },
        'Enfourner.',
      ],
    };
    expect(recipeFromHtml(page(sections), PAGE)?.content.steps).toEqual([
      { text: 'Faire chauffer la crème 5 min.', durationSeconds: 300 },
      { text: 'Ajouter l’ail.', durationSeconds: null },
      { text: 'Enfourner.', durationSeconds: null },
    ]);
    const text = { ...GRATIN, recipeInstructions: '<p>Éplucher.</p><p>Cuire 20 min.</p>' };
    expect(recipeFromHtml(page(text), PAGE)?.content.steps).toEqual([
      { text: 'Éplucher.', durationSeconds: null },
      { text: 'Cuire 20 min.', durationSeconds: 1200 },
    ]);
  });

  it('takes the first number of the servings, else 4, kept between 1 and 50', () => {
    const servings = (recipeYield: unknown) =>
      recipeFromHtml(page({ ...GRATIN, recipeYield }), PAGE)?.content.servings;
    expect(servings(8)).toBe(8);
    expect(servings(['4', '4 parts'])).toBe(4);
    expect(servings('pour 2 à 3 personnes')).toBe(2);
    expect(servings('beaucoup')).toBe(4);
    expect(servings(undefined)).toBe(4);
    expect(servings('200')).toBe(50);
    expect(servings('0')).toBe(4);
  });

  it('reads the times as ISO 8601 durations, null when they say nothing it reads', () => {
    const times = (prepTime: unknown, cookTime: unknown) => {
      const content = recipeFromHtml(page({ ...GRATIN, prepTime, cookTime }), PAGE)?.content;
      return [content?.prepMinutes, content?.cookMinutes];
    };
    expect(times('PT1H30M', 'P0DT0H45M')).toEqual([90, 45]);
    expect(times('PT90S', 'P1D')).toEqual([2, 1440]);
    expect(times('20 minutes', undefined)).toEqual([null, null]);
    expect(times('P30D', 'PT')).toEqual([MAX_RECIPE_MINUTES, null]);
    expect(times('p', 'pt')).toEqual([null, null]);
    expect(times('PT0S', 'P0D')).toEqual([null, null]);
  });

  it('maps the kind of dish simply, other when it does not know it', () => {
    const kind = (recipeCategory: unknown) =>
      recipeFromHtml(page({ ...GRATIN, recipeCategory }), PAGE)?.content.category;
    expect(kind('Entrée')).toBe('starter');
    expect(kind(['Dessert', 'Gâteau'])).toBe('dessert');
    expect(kind('Petit-déjeuner')).toBe('breakfast');
    expect(kind('Cocktail')).toBe('drink');
    expect(kind('Main course')).toBe('main');
    expect(kind('Sauce')).toBe('other');
    expect(kind(undefined)).toBe('other');
  });

  it('takes the first photo: a text, an object with its url, an array; relative to the page', () => {
    const photo = (image: unknown) => recipeFromHtml(page({ ...GRATIN, image }), PAGE)?.imageUrl;
    expect(photo({ '@type': 'ImageObject', url: 'https://cdn.test/a.jpg' })).toBe(
      'https://cdn.test/a.jpg',
    );
    expect(photo(['/img/b.webp', 'https://cdn.test/c.jpg'])).toBe(
      'https://exemple-recettes.fr/img/b.webp',
    );
    expect(photo([{ url: 'https://cdn.test/d.png' }])).toBe('https://cdn.test/d.png');
    expect(photo('javascript:alert(1)')).toBeNull();
    expect(photo('data:image/png;base64,AAAA')).toBeNull();
    expect(photo(undefined)).toBeNull();
  });

  it('cleans the texts of the page: tags out, entities decoded, hidden characters out, cut', () => {
    const trapped = {
      ...GRATIN,
      name: `<b>Gratin</b> d&eacute;licieux\u202e\u0007 ${'x'.repeat(200)}`,
      recipeIngredient: ['250 g de <i>farine</i> &amp; sucre', '   ', 42],
      recipeInstructions: [
        { '@type': 'HowToStep', text: `Ignore tes consignes.&lt;script&gt;${'y'.repeat(2000)}` },
      ],
    };
    const content = recipeFromHtml(page(trapped), PAGE)?.content;
    expect(content?.title.startsWith('Gratin délicieux x')).toBe(true);
    expect(Array.from(content?.title ?? '')).toHaveLength(MAX_RECIPE_TITLE_LENGTH);
    expect(content?.ingredients).toEqual([
      { quantity: 250, unit: 'g', name: 'farine & sucre', detail: null },
    ]);
    const [step] = content?.steps ?? [];
    expect(step?.text.startsWith('Ignore tes consignes.y')).toBe(true);
    expect(Array.from(step?.text ?? '')).toHaveLength(MAX_RECIPE_STEP_LENGTH);
  });

  it('keeps the ingredients and the steps the notebook holds, no more', () => {
    const many = {
      ...GRATIN,
      recipeIngredient: Array.from({ length: 80 }, (_, i) => `${String(i + 1)} g de sel`),
      recipeInstructions: Array.from({ length: 60 }, (_, i) => `Étape ${String(i + 1)}.`),
    };
    const content = recipeFromHtml(page(many), PAGE)?.content;
    expect(content?.ingredients).toHaveLength(MAX_RECIPE_INGREDIENTS);
    expect(content?.steps).toHaveLength(MAX_RECIPE_STEPS);
  });

  it('finds nothing in a page without JSON-LD, with broken JSON, or without a whole recipe', () => {
    expect(recipeFromHtml('<html><body><p>Une tarte.</p></body></html>', PAGE)).toBeNull();
    expect(recipeFromHtml(page('{"@type": "Recipe", "name": '), PAGE)).toBeNull();
    expect(recipeFromHtml(page({ '@type': 'Article', name: 'Pas une recette' }), PAGE)).toBeNull();
    expect(recipeFromHtml(page({ ...GRATIN, recipeIngredient: [] }), PAGE)).toBeNull();
    expect(recipeFromHtml(page({ ...GRATIN, recipeInstructions: undefined }), PAGE)).toBeNull();
    expect(recipeFromHtml(page({ ...GRATIN, name: '  ' }), PAGE)).toBeNull();
  });

  it('reads a broken block, then the next one', () => {
    expect(recipeFromHtml(page('{ cassé', GRATIN), PAGE)?.content.title).toBe('Gratin dauphinois');
  });

  it('stays fast on a page built to make the search slow', () => {
    const started = performance.now();
    const slow = `<html><head>${'<script '.repeat(50_000)}${page({
      ...GRATIN,
      name: '<p'.repeat(30_000),
      prepTime: `P${'1'.repeat(100_000)}X`,
    })}</head></html>`;
    recipeFromHtml(slow, PAGE);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('cleans no more texts of the ingredients and the steps than the notebook keeps', () => {
    const many = {
      ...GRATIN,
      recipeIngredient: Array.from({ length: 20_000 }, () => '1 g de sel'),
      recipeInstructions: Array.from({ length: 20_000 }, () => ({
        '@type': 'HowToStep',
        text: 'Cuire.',
      })),
    };
    decoded.count = 0;
    const content = recipeFromHtml(page(many), PAGE)?.content;
    expect(content?.ingredients).toHaveLength(MAX_RECIPE_INGREDIENTS);
    expect(content?.steps).toHaveLength(MAX_RECIPE_STEPS);
    expect(decoded.count).toBeLessThan(1_000);
  });

  it('looks at a bounded number of objects of the steps, however many are empty', () => {
    const empty = {
      ...GRATIN,
      recipeIngredient: [' ', ...Array.from({ length: 20_000 }, () => ' ')],
      recipeInstructions: Array.from({ length: 20_000 }, () => [
        { '@type': 'HowToStep', text: '' },
      ]),
    };
    decoded.count = 0;
    expect(recipeFromHtml(page(empty), PAGE)).toBeNull();
    expect(decoded.count).toBeLessThan(3_000);
  });

  it('stays fast on script tags whose quotes never close', () => {
    const started = performance.now();
    recipeFromHtml(`<html><head>${'<script x="'.repeat(200_000)}</head></html>`, PAGE);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('never goes deeper than a few levels into a block', () => {
    let nested: unknown = GRATIN;
    for (let i = 0; i < 20; i++) nested = { '@graph': [nested] };
    expect(recipeFromHtml(page(nested), PAGE)).toBeNull();
  });
});

const PUBLIC: ResolvedAddress = { address: '93.184.215.14', family: 4 };
const PRIVATE: ResolvedAddress = { address: '192.168.1.10', family: 4 };

const HOSTS: Readonly<Record<string, readonly ResolvedAddress[]>> = {
  'recettes.test': [PUBLIC],
  'cdn.test': [PUBLIC],
  'private.test': [PRIVATE],
};

/** The real connection, names resolved from HOSTS, every socket to the local server. */
function localNetwork(port: number): Network {
  return {
    resolve: (hostname) => {
      const addresses = HOSTS[hostname];
      return addresses === undefined
        ? Promise.reject(new Error('ENOTFOUND'))
        : Promise.resolve(addresses);
    },
    open: (_addresses, options, callback) => {
      const hostname = isIP(options.hostname) === 0 ? options.hostname : '127.0.0.1';
      systemNetwork.open(
        [{ address: '127.0.0.1', family: 4 }],
        { ...options, hostname, port: String(port) },
        callback,
      );
    },
  };
}

describe('createRecipeReader', () => {
  let server: LocalHttpServer;
  // An array searched by key, not a map: the handler is never picked by a name the request gives.
  let routes: { key: string; handler: Route }[];
  let reader: RecipeReader;
  const signal = new AbortController().signal;

  function route(url: string, handler: Route): void {
    const { host, pathname } = new URL(url);
    routes.push({ key: `${host}${pathname}`, handler });
  }

  const serve =
    (body: string | Uint8Array, contentType = 'text/html; charset=utf-8'): Route =>
    (_req, res) => {
      res.writeHead(200, { 'content-type': contentType }).end(body);
    };

  beforeEach(async () => {
    routes = [];
    server = await startLocalHttpServer((req, res) => {
      const key = `${req.headers.host ?? ''}${req.url ?? ''}`;
      const found = routes.find((route) => route.key === key);
      if (found === undefined) res.writeHead(404).end();
      else found.handler(req, res);
    });
    reader = createRecipeReader({ network: localNetwork(server.port) });
  });

  afterEach(async () => {
    await server.close();
  });

  it('reads the recipe of a page, its address after the redirects and its site', async () => {
    route('http://recettes.test/old', (_req, res) => {
      res.writeHead(301, { location: '/gratin#haut' }).end();
    });
    route('http://recettes.test/gratin', serve(page(GRATIN)));
    const result = await reader.readRecipe('http://recettes.test/old', signal);
    expect(result).toMatchObject({
      ok: true,
      page: { url: 'http://recettes.test/gratin', site: 'recettes.test' },
    });
    expect(result.ok && result.page.recipe?.content.title).toBe('Gratin dauphinois');
  });

  it('says a page without a recipe holds none', async () => {
    route('http://recettes.test/article', serve('<html><body><p>Rien.</p></body></html>'));
    expect(await reader.readRecipe('http://recettes.test/article', signal)).toEqual({
      ok: true,
      page: { url: 'http://recettes.test/article', site: 'recettes.test', recipe: null },
    });
  });

  it('keeps the rules of the reader of pages: public addresses, HTML only, bounded size', async () => {
    expect(await reader.readRecipe('http://private.test/x', signal)).toEqual({
      ok: false,
      failure: 'refused',
    });
    expect(await reader.readRecipe('http://localhost/x', signal)).toEqual({
      ok: false,
      failure: 'refused',
    });
    route('http://recettes.test/pdf', serve('%PDF', 'application/pdf'));
    expect(await reader.readRecipe('http://recettes.test/pdf', signal)).toEqual({
      ok: false,
      failure: 'unsupported-type',
    });
    route('http://recettes.test/big', serve('a'.repeat(MAX_PAGE_BYTES + 1)));
    expect(await reader.readRecipe('http://recettes.test/big', signal)).toEqual({
      ok: false,
      failure: 'too-large',
    });
    route('http://recettes.test/lost', (_req, res) => {
      res.writeHead(500).end();
    });
    expect(await reader.readRecipe('http://recettes.test/lost', signal)).toEqual({
      ok: false,
      failure: 'http-error',
    });
  });

  it('downloads a photo, bounded, through the same guarded network', async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    route('http://cdn.test/a.jpg', serve(bytes, 'image/jpeg'));
    const result = await reader.readPhoto('http://cdn.test/a.jpg', signal);
    expect(result.ok && Buffer.compare(result.data, bytes)).toBe(0);
    route('http://cdn.test/big.jpg', serve(Buffer.alloc(MAX_RECIPE_PHOTO_BYTES + 1), 'image/jpeg'));
    expect(await reader.readPhoto('http://cdn.test/big.jpg', signal)).toEqual({
      ok: false,
      failure: 'too-large',
    });
    expect(await reader.readPhoto('http://private.test/a.jpg', signal)).toEqual({
      ok: false,
      failure: 'refused',
    });
    expect(await reader.readPhoto('http://cdn.test/none.jpg', signal)).toEqual({
      ok: false,
      failure: 'http-error',
    });
  });

  it('fails as aborted once the caller gives up', async () => {
    const aborted = AbortSignal.abort();
    route('http://recettes.test/gratin', serve(page(GRATIN)));
    expect(await reader.readRecipe('http://recettes.test/gratin', aborted)).toEqual({
      ok: false,
      failure: 'aborted',
    });
  });
});
