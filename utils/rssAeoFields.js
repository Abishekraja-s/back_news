/**
 * Auto-build AEO Entities + Question headings from RSS title/body
 * (no Gemini required — works offline during ingest).
 */

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'in', 'to', 'for', 'on', 'is', 'with', 'from', 'at', 'by', 'as',
  'this', 'that', 'are', 'was', 'were', 'be', 'been', 'will', 'its', 'new', 'after', 'over', 'into',
  'says', 'said', 'has', 'have', 'had', 'not', 'but', 'also', 'about', 'their', 'they', 'his', 'her',
  'who', 'what', 'when', 'where', 'why', 'how', 'all', 'can', 'more', 'than', 'out', 'up', 'one',
  'மற்றும்', 'ஒரு', 'இந்த', 'அந்த', 'என்ற', 'ஆக', 'உள்ள', 'என', 'முதல்', 'போன்ற', 'ஆனால்',
]);

const hasTamil = (s = '') => /[\u0B80-\u0BFF]/.test(String(s || ''));

const plain = (htmlOrText = '') =>
  String(htmlOrText || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const tokenize = (text = '') =>
  String(text)
    .split(/[\s,|/–—:·.•\-_/\\()[\]{}«»""'']+/u)
    .map((w) => w.trim())
    .filter((w) => w.length > 1 && !STOP.has(w.toLowerCase()));

/** Prefer multi-word Proper Nouns from English, plus strong Tamil tokens. */
const extractEntities = ({ title, excerpt, content, tags = [], categoryHint = '' }) => {
  const titlePlain = plain(title);
  const bodyPlain = plain(`${excerpt || ''} ${content || ''}`).slice(0, 2500);
  const found = [];

  // English Title Case / ALLCAPS phrases from title
  const proper = titlePlain.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/g) || [];
  proper.forEach((p) => found.push(p.trim()));

  // Single significant English title words (capitalized)
  const caps = titlePlain.match(/\b([A-Z][a-z]{2,})\b/g) || [];
  caps.forEach((p) => {
    if (!STOP.has(p.toLowerCase())) found.push(p);
  });

  // Tamil tokens from title (length ≥ 3)
  const ta = titlePlain.match(/[\u0B80-\u0BFF]{3,}/g) || [];
  ta.forEach((p) => found.push(p));

  // Extra from body: Tamil place/org-ish long tokens
  const bodyTa = bodyPlain.match(/[\u0B80-\u0BFF]{4,}/g) || [];
  bodyTa.slice(0, 8).forEach((p) => found.push(p));

  if (categoryHint) found.push(String(categoryHint).trim());
  (Array.isArray(tags) ? tags : []).forEach((t) => {
    const s = String(t || '').trim();
    if (s && !/^(tamil|தமிழ்|rss)$/i.test(s)) found.push(s);
  });

  // Fallback: top title words
  if (found.length < 3) {
    tokenize(titlePlain).slice(0, 6).forEach((w) => found.push(w));
  }

  const uniq = [];
  const seen = new Set();
  for (const raw of found) {
    const s = String(raw || '').trim();
    if (!s || s.length < 2) continue;
    const key = s.toLowerCase();
    if (seen.has(key) || STOP.has(key)) continue;
    seen.add(key);
    uniq.push(s);
    if (uniq.length >= 10) break;
  }
  return uniq;
};

/** Question-style AEO headings from the story title. */
const buildQuestionHeadings = ({ title, entities = [] }) => {
  const t = plain(title).replace(/[?.!]+$/g, '').trim();
  if (!t) return [];
  const short = t.length > 70 ? `${t.slice(0, 67)}…` : t;
  const topic = entities[0] || tokenize(t).slice(0, 3).join(' ') || short;
  const ta = hasTamil(t);

  if (ta) {
    return [
      `${short} — என்ன நடந்தது?`,
      `${topic} குறித்து முக்கிய தகவல்கள் என்ன?`,
      `இதன் அடுத்த கட்டம் என்ன?`,
      `${topic} ஏன் முக்கியம்?`,
    ].slice(0, 4);
  }

  return [
    `What happened: ${short}?`,
    `Why does ${topic} matter?`,
    `What should you know about ${topic}?`,
    `What comes next after ${short}?`,
  ].slice(0, 4);
};

/**
 * @returns {{ entities: string[], aeoHeadings: string[] }}
 */
export const buildRssAeoFields = ({
  title = '',
  excerpt = '',
  content = '',
  tags = [],
  categoryHint = '',
} = {}) => {
  const entities = extractEntities({ title, excerpt, content, tags, categoryHint });
  const aeoHeadings = buildQuestionHeadings({ title, entities });
  return { entities, aeoHeadings };
};

export default { buildRssAeoFields };
