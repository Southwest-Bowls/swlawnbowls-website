// The ONE privacy policy: its words live only in legal-data.json ("privacy"). The app shows them at /app/privacy, and the public
// page privacy.html is generated from the same file by scripts/build-privacy.mjs. tests/privacy-one-source.test.js fails if the
// page and the file ever differ. Edit legal-data.json, then run: node scripts/build-privacy.mjs
export const START = '<!-- legal:start (generated from legal-data.json by scripts/build-privacy.mjs; do not edit this part by hand) -->';
export const END = '<!-- legal:end -->';
const DELETE_PAGE = 'swlawnbowls-website.vercel.app/delete-account';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Text is plain in the file. On the web page, an email address and the delete-account address become links.
const paragraph = (t) => esc(t)
  .replace(/webmaster@swlawnbowls\.org/g, '<a href="mailto:webmaster@swlawnbowls.org">webmaster@swlawnbowls.org</a>')
  .replace(DELETE_PAGE, `<a href="/delete-account">${DELETE_PAGE}</a>`);

export function renderPrivacy(privacy) {
  const out = [START, `<h1>${esc(privacy.title)}</h1>`, `<p class="mut">Southwest Bowls app &middot; ${esc(privacy.updated)}</p>`];
  for (const s of privacy.sections) {
    out.push(`<h2>${esc(s.h)}</h2>`);
    for (const t of s.p) out.push(`<p>${paragraph(t)}</p>`);
  }
  out.push(END);
  return out.join('\n');
}

export function fillPage(html, privacy) {
  const a = html.indexOf(START), b = html.indexOf(END);
  if (a < 0 || b < a) throw new Error('privacy.html has no generated section');
  return html.slice(0, a) + renderPrivacy(privacy) + html.slice(b + END.length);
}
