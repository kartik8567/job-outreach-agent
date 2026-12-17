// Small, dependency-free HTML helpers: good enough to read public company pages.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: ',', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...' };

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function htmlToText(html) {
  let s = String(html || '');
  if (/&lt;\w/.test(s) && !/<\w/.test(s)) s = decodeEntities(s); // entity-escaped HTML (Greenhouse content)
  s = s
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(nav|header|footer)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/section|\/article)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(s)
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export function titleOf(html) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : null;
}

export function linksOf(html, baseUrl) {
  const out = [];
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    try {
      const href = new URL(decodeEntities(m[1]), baseUrl).toString();
      out.push({ href, text: htmlToText(m[2]).slice(0, 80) });
    } catch { /* ignore bad links */ }
  }
  return out;
}

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9.-]+\.[a-z]{2,24}/gi;
const BAD_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|sentry|wixpress|domain)\.|^(u003e|x22)/i;

// Emails that are literally published on the page (mailto links and visible text). Never constructed.
export function emailsOf(htmlOrText) {
  const s = decodeEntities(String(htmlOrText || '')).replace(/\s*\[\s*at\s*\]\s*/gi, '@');
  const found = new Set();
  for (const m of s.matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/\.+$/, '');
    if (!BAD_EMAIL.test(e)) found.add(e);
  }
  return [...found];
}
