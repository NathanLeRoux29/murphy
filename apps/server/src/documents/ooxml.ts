import path from 'node:path';

import { scanXml } from './xml.js';
import type { ZipArchive } from './zip.js';

/** A relationship of a part to another (`Type` ends with what it is: `/worksheet`, `/styles`). */
export interface Relationship {
  type: string;
  /** The path of the target within the archive, without a leading `/`. */
  target: string;
}

/** Where the relationships of a part are: `xl/workbook.xml` → `xl/_rels/workbook.xml.rels`. */
function relationshipsPath(part: string): string {
  const { dir, base } = path.posix.parse(part);
  return path.posix.join(dir, '_rels', `${base}.rels`);
}

/** A target resolved from its part: absolute (`/xl/...`) or relative to the part's folder. */
function resolveTarget(part: string, target: string): string {
  const joined = target.startsWith('/')
    ? target
    : path.posix.join(path.posix.dirname(part), target);
  return path.posix.normalize(joined).replace(/^\/+/u, '');
}

/**
 * The relationships of a part (`''` for the package itself), by id. External targets (links to
 * the web or to other files) are left out: nothing outside the archive is ever read.
 */
export function relationshipsOf(zip: ZipArchive, part: string): Map<string, Relationship> {
  const relationships = new Map<string, Relationship>();
  const xml = zip.text(part === '' ? '_rels/.rels' : relationshipsPath(part));
  if (xml === undefined) return relationships;
  scanXml(xml, {
    open(name, attributes) {
      const { Id: id, Type: type, Target: target, TargetMode: mode } = attributes;
      if (name !== 'Relationship' || id === undefined || target === undefined) return;
      if (mode === 'External') return;
      relationships.set(id, { type: type ?? '', target: resolveTarget(part, target) });
    },
  });
  return relationships;
}

/** The first target of a relationship whose type ends with `/<kind>`. */
export function targetOf(
  relationships: Map<string, Relationship>,
  kind: string,
): string | undefined {
  for (const { type, target } of relationships.values()) {
    if (type.endsWith(`/${kind}`)) return target;
  }
  return undefined;
}

/** The main part of an Office document (`word/document.xml`, `xl/workbook.xml`). */
export function mainPart(zip: ZipArchive): string | undefined {
  return targetOf(relationshipsOf(zip, ''), 'officeDocument');
}

/**
 * What an Office archive holds, by the content type of its main part: a Word document (macros
 * and templates included: nothing of them is run) or a workbook; `undefined` otherwise (a
 * presentation, a ZIP of anything).
 */
export function officeKind(zip: ZipArchive): 'word' | 'sheet' | undefined {
  const main = mainPart(zip);
  const types = zip.text('[Content_Types].xml');
  if (main === undefined || types === undefined) return undefined;
  let contentType: string | undefined;
  scanXml(types, {
    open(name, attributes) {
      if (name === 'Override' && attributes['PartName']?.replace(/^\/+/u, '') === main) {
        contentType = attributes['ContentType'];
        return false;
      }
    },
  });
  if (contentType?.includes('wordprocessingml') === true) return 'word';
  if (contentType?.includes('spreadsheetml') === true) return 'sheet';
  return undefined;
}
