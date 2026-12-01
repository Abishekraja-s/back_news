import slugify from 'slugify';
import { slugify as translitSlugify } from 'transliteration';
import Article from '../models/Article.js';
import GoogleNewsItem from '../models/GoogleNewsItem.js';

const isGarbageSlug = (s = '') =>
  !s ||
  s.length < 2 ||
  /[^\x00-\x7f]/.test(s) || // non-ASCII (e.g. Tamil) not allowed
  !/[a-z]/i.test(s) || // must have at least one English letter
  /^[\s.\-_:!|0-9]+$/u.test(s) ||
  /^(rss|article|news)-[a-z0-9]+$/i.test(s);

/**
 * English-only URL slug from title (Tamil/other scripts → Latin via transliteration).
 */
export const titleToSlugBase = (title = '', fallbackPrefix = 'article') => {
  const text = String(title || '').trim();

  // 1) Transliterate any script to Latin, then strict ASCII slug
  let base = '';
  try {
    base = translitSlugify(text, { lowercase: true, separator: '-', allowedChars: 'a-zA-Z0-9-' }) || '';
  } catch {
    base = '';
  }

  base = String(base)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);

  // 2) Fallback: plain slugify / ASCII strip
  if (isGarbageSlug(base)) {
    base =
      slugify(text, { lower: true, strict: true, locale: 'en' }) ||
      slugify(text, { lower: true, strict: true }) ||
      '';
    base = String(base)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 100);
  }

  if (isGarbageSlug(base)) {
    base = `${fallbackPrefix}-${Date.now().toString(36)}`;
  }
  return base;
};

const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const generateSlug = async (title, excludeId = null) => {
  const baseSlug = titleToSlugBase(title, 'article');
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

export const generateGoogleNewsSlug = async (title, excludeId = null) => {
  const baseSlug = titleToSlugBase(title, 'news');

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
