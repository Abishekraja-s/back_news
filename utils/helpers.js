import slugify from 'slugify';
import Article from '../models/Article.js';
import GoogleNewsItem from '../models/GoogleNewsItem.js';

const hasTamil = (s = '') => /[\u0B80-\u0BFF]/.test(String(s || ''));

const isGarbageSlug = (s = '') =>
  !s ||
  s.length < 2 ||
  /[^\x00-\x7f]/.test(s) || // non-ASCII (e.g. Tamil) not allowed
  !/[a-z]/i.test(s) || // must have at least one English letter
  /^[\s.\-_:!|0-9]+$/u.test(s) ||
  /^(rss|article|news)-[a-z0-9]+$/i.test(s);

/** True when slug looks like bad Tamil→Latin “Tanglish” (doubled letters / gibberish). */
export const isTanglishSlug = (s = '') => {
  const slug = String(s || '').toLowerCase();
  if (!slug || !/[a-z]/.test(slug)) return false;
  // Common Tanglish patterns: long runs of same letter, awkward clusters from transliteration
  if (/(.)\1{2,}/.test(slug.replace(/-/g, ''))) return true;
  if (/lluur|ntai|perru|villlaa|aarraa|ptippu|pcumai|ilkkiy/i.test(slug)) return true;
  return false;
};

const asciiSlugify = (text = '') => {
  let base =
    slugify(String(text || ''), { lower: true, strict: true, locale: 'en' }) ||
    slugify(String(text || ''), { lower: true, strict: true }) ||
    '';
  return String(base)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
};

/** Tamil/other script title → real English words for URL slug (not Tanglish). */
const translateTitleToEnglishForSlug = async (title = '') => {
  const q = String(title || '').trim().slice(0, 400);
  if (!q) return '';
  if (!hasTamil(q)) return q;
  try {
    const url =
      'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=ta&tl=en&q=' +
      encodeURIComponent(q);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'application/json,text/plain,*/*',
      },
    });
    if (!res.ok) return '';
    const data = await res.json().catch(() => null);
    if (Array.isArray(data) && typeof data[0] === 'string') return data[0].trim();
    if (Array.isArray(data?.[0]) && typeof data[0][0] === 'string') return data[0][0].trim();
    return '';
  } catch {
    return '';
  }
};

/**
 * English-only URL slug from title.
 * Tamil titles are translated to English first — never Tanglish transliteration.
 */
export const titleToSlugBase = (title = '', fallbackPrefix = 'article') => {
  const text = String(title || '').trim();

  // Prefer Latin/English letters already in the title
  let base = asciiSlugify(text);

  // If title was Tamil-only, asciiSlugify is empty/garbage — caller should use async path
  if (isGarbageSlug(base) || isTanglishSlug(base)) {
    base = `${fallbackPrefix}-${Date.now().toString(36)}`;
  }
  return base;
};

const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const uniqueArticleSlug = async (baseSlug, excludeId = null) => {
  const filter = {
    slug: { $regex: `^${escapeRegex(baseSlug)}(-\\d+)?$` },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const taken = await Article.find(filter).select('slug').lean();
  const used = new Set(taken.map((r) => r.slug));

  if (!used.has(baseSlug)) return baseSlug;
  let counter = 1;
  while (used.has(`${baseSlug}-${counter}`)) counter += 1;
  return `${baseSlug}-${counter}`;
};

/** Collapse aaa→aa so Tanglish typos (nnnn vs nnn) still match. */
export const collapseSlugRepeats = (s = '') =>
  String(s || '')
    .toLowerCase()
    .replace(/(.)\1{2,}/g, '$1$1');

/** Tiny Levenshtein for near-miss Tanglish share URLs (≤120 chars). */
export const slugEditDistance = (a = '', b = '') => {
  const s = String(a);
  const t = String(b);
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const rows = Array.from({ length: s.length + 1 }, () => new Array(t.length + 1).fill(0));
  for (let i = 0; i <= s.length; i++) rows[i][0] = i;
  for (let j = 0; j <= t.length; j++) rows[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + cost
      );
    }
  }
  return rows[s.length][t.length];
};

/**
 * Exact slug, then near-miss (prefix / collapsed repeats) for WhatsApp OG shares.
 * Tanglish slugs often differ by one duplicated letter after OCR/copy.
 */
export const findBySlugFlexible = async (Model, rawSlug, extraFilter = {}, queryOpts = {}) => {
  const slug = decodeURIComponent(String(rawSlug || '').trim());
  if (!slug) return null;

  const exact = await Model.findOne({ slug, ...extraFilter }, null, queryOpts);
  if (exact) return exact;

  if (slug.length < 20) return null;

  // Short stable prefix (before Tanglish letter-run typos diverge)
  const stablePrefix = slug.slice(0, 12);
  const candidates = await Model.find(
    {
      ...extraFilter,
      slug: { $regex: `^${escapeRegex(stablePrefix)}` },
    },
    null,
    queryOpts
  )
    .limit(40)
    .exec();

  if (!candidates?.length) return null;

  const wantNorm = collapseSlugRepeats(slug);
  let best = null;
  let bestScore = Infinity;
  for (const row of candidates) {
    const cand = String(row.slug || '');
    if (cand === slug) return row;
    const dist = slugEditDistance(collapseSlugRepeats(cand), wantNorm);
    const score = dist + Math.abs(cand.length - slug.length) * 0.05;
    if (score < bestScore) {
      bestScore = score;
      best = row;
    }
  }

  // Allow small typos (1–4 edits on collapsed form) for long Tanglish slugs
  if (best && bestScore <= 4) return best;
  return null;
};

export const generateSlug = async (title, excludeId = null) => {
  const text = String(title || '').trim();
  let englishSource = text;

  // Tamil (or mostly non-English) → translate to real English, then slugify
  if (hasTamil(text) || isGarbageSlug(asciiSlugify(text))) {
    const en = await translateTitleToEnglishForSlug(text);
    if (en && !hasTamil(en)) englishSource = en;
  }

  let baseSlug = asciiSlugify(englishSource);
  if (isGarbageSlug(baseSlug) || isTanglishSlug(baseSlug)) {
    baseSlug = `article-${Date.now().toString(36)}`;
  }
  return uniqueArticleSlug(baseSlug, excludeId);
};

export const generateGoogleNewsSlug = async (title, excludeId = null) => {
  const text = String(title || '').trim();
  let englishSource = text;
  if (hasTamil(text) || isGarbageSlug(asciiSlugify(text))) {
    const en = await translateTitleToEnglishForSlug(text);
    if (en && !hasTamil(en)) englishSource = en;
  }
  let baseSlug = asciiSlugify(englishSource);
  if (isGarbageSlug(baseSlug) || isTanglishSlug(baseSlug)) {
    baseSlug = `news-${Date.now().toString(36)}`;
  }

  let slug = baseSlug;
  let counter = 1;

  while (true) {
    const gnQuery = { slug };
    if (excludeId) gnQuery._id = { $ne: excludeId };
    const [articleExists, gnExists] = await Promise.all([
      Article.findOne({ slug }).select('_id').lean(),
      GoogleNewsItem.findOne(gnQuery).select('_id').lean(),
    ]);
    if (!articleExists && !gnExists) break;
    slug = `${baseSlug}-${counter}`;
    counter++;
  }

  return slug;
};

export const paginate = (page = 1, limit = 10) => {
  const p = Math.max(1, parseInt(page, 10));
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  return { page: p, limit: l, skip: (p - 1) * l };
};

export const getImageUrl = (req, path) => {
  if (!path) return '';
  if (path.startsWith('http')) return path;
  return `${req.protocol}://${req.get('host')}${path}`;
};
