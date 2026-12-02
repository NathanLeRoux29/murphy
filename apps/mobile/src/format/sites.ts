/**
 * The first character of a source's site, in capitals: what the pill of the sources shows. The
 * server already writes a site whose name mixes scripts in punycode (`Source.site`): the app
 * shows the site as it comes.
 */
export function siteInitial(site: string): string {
  const [first = ''] = site;
  return first.toUpperCase();
}
