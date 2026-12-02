/**
 * Translate RSS-imported news English → Tamil.
 * Order: Gemini (when keyed) → Google gtx → MyMemory, with retries + global queue
 * so bulk auto-fetch does not drop Tamil conversion intermittently.
 */

import { resolveGeminiApiKey, parseGeminiJson } from './geminiService.js';

const MODEL = process.env.GEMINI_TRANSLATE_MODEL || 'gemini-3.8-flash';
const hasTamil = (s = '') => /[\u0B80-\u0BFF]/.test(String(s || ''));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const plain = (html = '') =>
  String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** True when text still has substantial English (Content must be translated). */
const isMostlyEnglish = (htmlOrText = '') => {
  const t = plain(htmlOrText);
  if (!t || t.length < 8) return false;
  const tamil = (t.match(/[\u0B80-\u0BFF]/g) || []).length;
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  if (latin < 12) return false;
  // Any meaningful English left → still needs convert
  if (!tamil) return true;
  return latin >= tamil;
};

const toHtmlParagraphs = (text = '') => {
  const parts = String(text)
    .split(/\n{2,}|\r\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!parts.length) return '';
  return parts.map((p) => `<p>${p}</p>`).join('\n');
};

/** Skip Gemini for a short window after billing/quota failures */
let geminiCooldownUntil = 0;

/** Serialize free-translator calls across concurrent ingest items */
let freeQueue = Promise.resolve();
const enqueueFree = (fn) => {
  const run = freeQueue.then(fn, fn);
  freeQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
};

/** Parse common Google translate JSON shapes into a Tamil string */
const parseGoogleTranslatePayload = (data) => {
  if (!data) return '';
  // clients5 dict-chrome-ex: ["tamil…"] or [["tamil…","en"]]
  if (Array.isArray(data)) {
    if (typeof data[0] === 'string') return data[0].trim();
    if (Array.isArray(data[0]) && typeof data[0][0] === 'string') {
      // gtx: [[["ta","en",…],…],…]  OR clients5 nested
      if (Array.isArray(data[0][0])) {
        return data[0]
          .map((row) => (Array.isArray(row) ? row[0] : ''))
          .filter(Boolean)
          .join('')
          .trim();
      }
      return String(data[0][0] || '').trim();
    }
  }
  return '';
};

const translateChunkGoogleClients5 = async (text) => {
  const chunk = String(text || '').trim().slice(0, 900);
  if (!chunk) return '';
  const url =
    'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=ta&q=' +
    encodeURIComponent(chunk);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'application/json,text/plain,*/*',
    },
  });
  if (!res.ok) return '';
  const data = await res.json().catch(() => null);
  const out = parseGoogleTranslatePayload(data);
  return hasTamil(out) ? out : '';
};

const translateChunkGoogleGtx = async (text) => {
  const chunk = String(text || '').trim().slice(0, 900);
  if (!chunk) return '';
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ta&dt=t&q=' +
    encodeURIComponent(chunk);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
  });
  if (!res.ok) return '';
  const data = await res.json().catch(() => null);
  const out = parseGoogleTranslatePayload(data);
  return hasTamil(out) ? out : '';
};

const translateChunkGoogle = async (text) => {
  const q = String(text || '').trim();
  if (!q) return '';
  if (hasTamil(q) && !isMostlyEnglish(q)) return q;
  // Prefer clients5 — gtx is often 429 after bulk RSS/gov usage
  try {
    const a = await translateChunkGoogleClients5(q);
    if (a) return a;
  } catch (err) {
    console.warn('[RssTranslate] Google clients5:', err.message);
  }
  try {
    const b = await translateChunkGoogleGtx(q);
    if (b) return b;
  } catch (err) {
    console.warn('[RssTranslate] Google gtx:', err.message);
  }
  return '';
};

const translateChunkMyMemory = async (text) => {
  const q = String(text || '').trim();
  if (!q) return '';
  if (hasTamil(q) && !isMostlyEnglish(q)) return q;
  const chunk = q.slice(0, 450);
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=en|ta`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  const out = String(data?.responseData?.translatedText || '').trim();
  if (!out || /MYMEMORY WARNING/i.test(out)) return '';
  return hasTamil(out) ? out : '';
};

const translateChunkFree = async (text, { retries = 2, priority = false } = {}) => {
  const q = String(text || '').trim();
  if (!q) return '';
  // Skip only when chunk is already Tamil-dominant (mixed English still translates)
  if (hasTamil(q) && !isMostlyEnglish(q)) return q;

  const run = async () => {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const g = await translateChunkGoogle(q);
        if (g) return g;
      } catch (err) {
        console.warn('[RssTranslate] Google:', err.message);
      }
      try {
        const m = await translateChunkMyMemory(q);
        if (m) return m;
      } catch (err) {
        console.warn('[RssTranslate] MyMemory:', err.message);
      }
      if (attempt < retries) await sleep(800 * (attempt + 1));
    }
    return '';
  };

  // Manual Convert to Tamil should not wait behind bulk gov/RSS queue
  if (priority) return run();
  return enqueueFree(run);
};

const translateLongFree = async (text, { maxChars = 3500, pauseMs = 400, priority = false } = {}) => {
  const full = String(text || '').trim();
  if (!full) return '';
  // Skip only when text is already Tamil-dominant
  if (hasTamil(full) && !isMostlyEnglish(full)) return full;

  const limited = full.slice(0, maxChars);
  const sentences = limited.match(/[^.!?\n]+[.!?\n]+|[^.!?\n]+$/g) || [limited];
  const chunks = [];
  let buf = '';
  for (const s of sentences) {
    const next = (buf + s).trim();
    if (next.length > 800 && buf) {
      chunks.push(buf);
      buf = s.trim();
    } else {
      buf = next;
    }
  }
  if (buf) chunks.push(buf);

  const parts = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const ta = await translateChunkFree(chunks[i], { priority });
    if (ta) parts.push(ta);
    if (i < chunks.length - 1) await sleep(pauseMs);
  }
  return parts.join(' ').trim();
};

const translateWithGemini = async ({ titleIn, excerptIn, contentPlain }) => {
  if (Date.now() < geminiCooldownUntil) return null;

  const { key } = await resolveGeminiApiKey();
  if (!key) return null;

  const prompt = `You are a professional Tamil news translator for a Tamil Nadu news website.
Translate the following English news into natural, journalistic Tamil (தமிழ்).

Rules:
- Keep facts accurate; do not invent details.
- Title: clear Tamil headline.
- Excerpt: 1–2 Tamil sentences summary.
- Content: full Tamil article body as plain text with blank lines between paragraphs (no HTML tags).
- Keep names of people/places in commonly used Tamil form when natural; otherwise keep English names.
- Return ONLY valid JSON with keys: title, excerpt, content

INPUT TITLE:
${titleIn}

INPUT EXCERPT:
${excerptIn}

INPUT CONTENT:
${contentPlain || excerptIn}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(key)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
      },
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Gemini HTTP ${res.status}`;
    console.warn('[RssTranslate] Gemini:', msg);
    if (res.status === 402 || res.status === 429 || /quota|billing|prepayment|credits/i.test(msg)) {
      geminiCooldownUntil = Date.now() + 15 * 60 * 1000;
      console.warn('[RssTranslate] Gemini cooldown 15m (billing/quota)');
    }
    return null;
  }

  const text =
    data?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('\n') || '';
  if (!text.trim()) return null;

  let parsed;
  try {
    parsed = parseGeminiJson(text);
  } catch {
    try {
      parsed = JSON.parse(text);
    } catch {
      console.warn('[RssTranslate] Could not parse Gemini JSON');
      return null;
    }
  }

  const outTitle = String(parsed.title || '').trim() || titleIn;
  const outExcerpt = String(parsed.excerpt || '').trim() || excerptIn;
  const outContent = String(parsed.content || '').trim();

  if (!hasTamil(outTitle) && !hasTamil(outContent || outExcerpt)) return null;

  return {
    title: outTitle,
    excerpt: outExcerpt.slice(0, 400),
    contentHtml: toHtmlParagraphs(outContent || outExcerpt),
  };
};

const translateWithFreeFallback = async ({ titleIn, excerptIn, contentPlain, priority = false }) => {
  // Title first (must succeed for list UI)
  let title = await translateChunkFree(titleIn, { retries: 3, priority });
  if (!hasTamil(title)) {
    await sleep(800);
    title = await translateChunkFree(titleIn, { retries: 2, priority });
  }
  if (!hasTamil(title)) {
    console.warn('[RssTranslate] Free translators failed on title — keeping English');
    return null;
  }

  await sleep(priority ? 200 : 300);
  let excerpt = await translateLongFree(excerptIn || contentPlain.slice(0, 500), {
    maxChars: 500,
    pauseMs: priority ? 200 : 350,
    priority,
  });
  if (!hasTamil(excerpt)) excerpt = title;

  await sleep(priority ? 200 : 300);
  let content = await translateLongFree(contentPlain || excerptIn, {
    maxChars: priority ? 12000 : 2800,
    pauseMs: priority ? 250 : 400,
    priority,
  });
  if (!hasTamil(content)) content = excerpt;

  return {
    title,
    excerpt: String(excerpt).slice(0, 400),
    contentHtml: toHtmlParagraphs(content),
  };
};

/**
 * @param {{ title?: string, excerpt?: string, content?: string, priority?: boolean }} opts
 * @returns {Promise<null|{ title: string, excerpt: string, contentHtml: string }>}
 */
export const translateNewsToTamil = async ({
  title = '',
  excerpt = '',
  content = '',
  priority = false,
} = {}) => {
  const titleIn = String(title || '').trim();
  const excerptIn = String(excerpt || '').trim();
  const contentPlain = plain(content).slice(0, 20000);

  // Fully Tamil (title + body) — skip API
  if (hasTamil(titleIn) && contentPlain && !isMostlyEnglish(contentPlain) && hasTamil(contentPlain)) {
    return {
      title: titleIn,
      excerpt: excerptIn || contentPlain.slice(0, 280),
      contentHtml: String(content || '').includes('<') ? content : toHtmlParagraphs(contentPlain),
    };
  }

  // Title already Tamil but body still English — translate body only
  if (hasTamil(titleIn) && contentPlain && isMostlyEnglish(contentPlain)) {
    try {
      const body = await translateWithFreeFallback({
        titleIn,
        excerptIn: (excerptIn && !isMostlyEnglish(excerptIn) ? excerptIn : '') || contentPlain.slice(0, 280),
        contentPlain,
        priority,
      });
      if (body) return { ...body, title: titleIn };
    } catch (err) {
      console.warn('[RssTranslate] body-only free translate:', err.message);
    }
  }

  // Manual Convert: prefer free Google clients5 first (Gemini often out of credits)
  if (priority) {
    try {
      console.log('[RssTranslate] Priority free en→ta (clients5)');
      const freeFirst = await translateWithFreeFallback({
        titleIn,
        excerptIn,
        contentPlain,
        priority: true,
      });
      if (freeFirst?.title && hasTamil(freeFirst.title)) return freeFirst;
    } catch (err) {
      console.warn('[RssTranslate] Priority free failed:', err.message);
    }
  }

  try {
    const gemini = await translateWithGemini({ titleIn, excerptIn, contentPlain });
    if (gemini?.title && hasTamil(gemini.title)) return gemini;
  } catch (err) {
    console.warn('[RssTranslate] Gemini error:', err.message);
  }

  try {
    console.log('[RssTranslate] Free en→ta (Google/MyMemory)');
    return await translateWithFreeFallback({ titleIn, excerptIn, contentPlain, priority });
  } catch (err) {
    console.warn('[RssTranslate] Free fallback failed:', err.message);
    return null;
  }
};

/** Translate a single plain-text field (skip if empty or already Tamil-dominant). */
export const translateTextToTamil = async (text, { priority = true } = {}) => {
  const q = String(text || '').trim();
  if (!q) return '';
  if (hasTamil(q) && !isMostlyEnglish(q)) return q;
  const out = await translateLongFree(q, {
    maxChars: Math.min(4000, Math.max(500, q.length + 50)),
    pauseMs: priority ? 200 : 350,
    priority,
  });
  return hasTamil(out) ? out : q;
};

/**
 * Translate full HTML Content to Tamil.
 * Always runs when body is mostly English — even if title/excerpt already Tamil.
 */
export const translateHtmlToTamil = async (html, { priority = true } = {}) => {
  const raw = String(html || '').trim();
  if (!raw) return '';
  const plainBody = plain(raw);
  if (!plainBody) return raw;
  // Skip only when body is already predominantly Tamil
  if (!isMostlyEnglish(plainBody) && hasTamil(plainBody)) return raw;

  console.log(
    `[RssTranslate] Content HTML → Tamil (${plainBody.length} chars, blocks…)`
  );

  const blockRe = /<(p|h[1-6]|li|blockquote|div)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  const matches = [...raw.matchAll(blockRe)];

  // Prefer full plain translate for reliability on long RSS HTML
  const taFull = await translateLongFree(plainBody, {
    maxChars: priority ? 16000 : 2800,
    pauseMs: priority ? 200 : 400,
    priority,
  });
  if (hasTamil(taFull) && taFull.length > 20) {
    return toHtmlParagraphs(taFull);
  }

  if (matches.length === 0) {
    return hasTamil(taFull) ? toHtmlParagraphs(taFull) : raw;
  }

  let cursor = 0;
  let out = '';
  let translatedBlocks = 0;
  for (const m of matches) {
    const full = m[0];
    const tag = m[1];
    const attrs = m[2] || '';
    const inner = m[3] || '';
    const start = m.index ?? 0;
    out += raw.slice(cursor, start);
    cursor = start + full.length;

    const innerPlain = plain(inner);
    if (!innerPlain || (!isMostlyEnglish(innerPlain) && hasTamil(innerPlain))) {
      out += full;
      continue;
    }
    // Long paragraphs: chunk
    let ta = '';
    if (innerPlain.length > 850) {
      ta = await translateLongFree(innerPlain, {
        maxChars: 4000,
        pauseMs: 180,
        priority,
      });
    } else {
      ta = await translateChunkFree(innerPlain, { retries: 3, priority });
    }
    if (ta && hasTamil(ta)) {
      out += `<${tag}${attrs}>${ta}</${tag}>`;
      translatedBlocks += 1;
    } else {
      out += full;
    }
    if (priority) await sleep(120);
  }
  out += raw.slice(cursor);

  if (translatedBlocks === 0 && isMostlyEnglish(out)) {
    // Last resort: whole body again
    const again = await translateLongFree(plainBody, {
      maxChars: 16000,
      pauseMs: 200,
      priority: true,
    });
    if (hasTamil(again)) return toHtmlParagraphs(again);
  }

  return out;
};

export { hasTamil, isMostlyEnglish };

export default {
  translateNewsToTamil,
  translateTextToTamil,
  translateHtmlToTamil,
  hasTamil,
  isMostlyEnglish,
};
