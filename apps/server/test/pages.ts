/** A sentence long enough for Readability to keep the paragraphs made of it. */
export const PARAGRAPH = 'Une phrase assez longue pour que Readability la garde dans l’article. ';

/** A page whose article Readability finds: two long paragraphs among a menu and a footer. */
export function articlePage(extra = ''): string {
  return `<!doctype html><html><head><title>Le titre</title>
<style>p { color: red }</style><script>var hidden = "script text";</script></head>
<body><nav><a href="/">Accueil</a><a href="/menu">Menu</a></nav>
<article><h1>Le titre</h1><p>${PARAGRAPH.repeat(6)}</p><p>Deuxième <b>paragraphe</b>. ${PARAGRAPH.repeat(6)}</p>${extra}</article>
<footer>Mentions légales</footer></body></html>`;
}

/** An article deep in nested blocks: Readability needs seconds, or more, to go through it. */
export function nestedPage(depth: number): string {
  return `<html><body>${'<div>'.repeat(depth)}<p>${PARAGRAPH.repeat(8)}</p>${'</div>'.repeat(depth)}</body></html>`;
}
