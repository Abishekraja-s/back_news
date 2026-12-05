import Setting from '../models/Setting.js';
import {
  DEFAULT_AEO_CONFIG,
  resolveGeminiModel,
} from '../config/aeoDefaults.js';

const SETTING_KEY = 'geminiApiKey';
const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const GEMINI_REQUEST_TIMEOUT_MS = Number(process.env.GEMINI_REQUEST_TIMEOUT_MS) || 120000;
const GEMINI_POST_TIMEOUT_MS = Number(process.env.GEMINI_POST_TIMEOUT_MS) || 30000;
const GEMINI_POLL_INTERVAL_MS = 1500;
const GEMINI_API_REVISION = '2026-05-20';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** fetch with AbortSignal timeout — throws a 504-style Error on abort */
const fetchGemini = async (url, options = {}, timeoutMs = GEMINI_REQUEST_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') {
      const err = new Error(
        `Gemini request timed out after ${Math.round(timeoutMs / 1000)} seconds. Try again in a minute.`
      );
      err.statusCode = 504;
      throw err;
    }
    const err = new Error(error?.message || 'Gemini network request failed');
    err.statusCode = 502;
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

const parseGeminiResponseBody = async (response) => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const throwGeminiHttpError = (response, payload = {}) => {
  const apiCode = payload?.error?.code;
  const apiMessage = payload?.error?.message || payload?.message || '';

  if (response.status === 429 || apiCode === 'too_many_requests' || /quota exceeded/i.test(apiMessage)) {
    const err = new Error(
      'Gemini API quota exceeded (free tier limit). Wait about 1 minute and try again, or upgrade your Google AI plan.'
    );
    err.statusCode = 429;
    throw err;
  }

  if (response.status === 402 || /payment|billing|prepayment|credits? are depleted|insufficient/i.test(apiMessage)) {
    const err = new Error(
      apiMessage?.trim() ||
        'Gemini billing credits are depleted. Add prepaid credits in Google AI Studio (https://ai.studio/projects), then try again.'
    );
    err.statusCode = 402;
    throw err;
  }

  const msg = apiMessage || `Gemini API error (${response.status})`;
  const err = new Error(msg);
  err.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
  throw err;
};

/** Poll GET /interactions/{id} until completed, failed, or deadline */
const pollInteractionUntilDone = async (interactionId, apiKey, deadlineMs) => {
  const pollUrl = `${INTERACTIONS_URL}/${encodeURIComponent(interactionId)}`;

  while (Date.now() < deadlineMs) {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) break;

    const response = await fetchGemini(
      pollUrl,
      {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
          'Api-Revision': GEMINI_API_REVISION,
        },
      },
      Math.min(20000, remaining)
    );

    const payload = await parseGeminiResponseBody(response);
    if (!response.ok) throwGeminiHttpError(response, payload);

    if (payload.status === 'completed' || payload.status === 'failed' || payload.status === 'incomplete') {
      return payload;
    }

    await sleep(GEMINI_POLL_INTERVAL_MS);
  }

  const err = new Error(
    `Gemini did not finish within ${Math.round(GEMINI_REQUEST_TIMEOUT_MS / 1000)} seconds. Try again in a minute.`
  );
  err.statusCode = 504;
  throw err;
};

export const maskApiKey = (key = '') => {
  if (!key || key.length < 8) return key ? '••••••••' : '';
  return `••••••••${key.slice(-4)}`;
};

/** Resolve API key: env wins, then DB setting. Never log the raw key. */
export const resolveGeminiApiKey = async () => {
  const fromEnv = (process.env.GEMINI_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };

  const row = await Setting.findOne({ key: SETTING_KEY }).lean();
  const fromDb = typeof row?.value === 'string' ? row.value.trim() : '';
  if (fromDb) return { key: fromDb, source: 'database' };

  return { key: '', source: 'none' };
};

export const saveGeminiApiKey = async (apiKey) => {
  const value = String(apiKey || '').trim();
  if (!value) {
    await Setting.deleteOne({ key: SETTING_KEY });
    return { cleared: true };
  }
  await Setting.findOneAndUpdate(
    { key: SETTING_KEY },
    { key: SETTING_KEY, value, group: 'secrets' },
    { upsert: true, new: true }
  );
  return { cleared: false, masked: maskApiKey(value) };
};

const extractBalancedJsonObject = (text = '') => {
  const start = text.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
};

/** Best-effort close of truncated JSON objects (common when maxOutputTokens is hit). */
const repairTruncatedJsonObject = (text = '') => {
  let s = String(text || '').trim();
  const start = s.indexOf('{');
  if (start === -1) return null;
  s = s.slice(start);

  // Drop trailing incomplete string fragment after last complete key/value
  // e.g. `"content": "<p>half…`  → trim back to last comma/brace
  let inString = false;
  let escape = false;
  let lastSafe = -1;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString && (ch === ',' || ch === '{' || ch === '[' || ch === '}' || ch === ']')) {
      lastSafe = i;
    }
  }
  if (inString && lastSafe > 0) {
    s = s.slice(0, lastSafe + 1);
  }

  // Close open braces/brackets
  const stack = [];
  inString = false;
  escape = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') stack.pop();
  }
  if (inString) s += '"';
  // Remove dangling comma before close
  s = s.replace(/,\s*$/, '');
  while (stack.length) s += stack.pop();

  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
};

/** Parse JSON from Gemini text — handles raw JSON, ```json blocks, and embedded objects */
export const parseGeminiJson = (text = '') => {
  if (text == null || typeof text !== 'string') {
    throw new Error('Gemini response did not contain JSON');
  }

  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Gemini response did not contain JSON');
  }

  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch {
    /* try other strategies */
  }

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const blocks = [];
  let match = fenceRegex.exec(trimmed);
  while (match) {
    blocks.push(match[1].trim());
    match = fenceRegex.exec(trimmed);
  }

  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(blocks[i]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      const balanced = extractBalancedJsonObject(blocks[i]);
      if (balanced) return balanced;
      const repaired = repairTruncatedJsonObject(blocks[i]);
      if (repaired) return repaired;
    }
  }

  const balanced = extractBalancedJsonObject(trimmed);
  if (balanced) return balanced;

  const repaired = repairTruncatedJsonObject(trimmed);
  if (repaired) return repaired;

  throw new Error('Gemini response did not contain JSON');
};

const validateAeoPayload = (data) => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Gemini response did not contain a valid JSON object');
  }
  return data;
};

const buildAeoJsonSchema = (targetType = 'page') => {
  const schema = {
    type: 'object',
    properties: {
      metaTitle: { type: 'string' },
      metaDescription: { type: 'string' },
      focusKeyword: { type: 'string' },
      secondaryKeywords: { type: 'array', items: { type: 'string' } },
      h1: { type: 'string' },
      headings: { type: 'array', items: { type: 'string' } },
      directAnswer: { type: 'string' },
      aiSummary: { type: 'string' },
      entities: { type: 'array', items: { type: 'string' } },
      faqs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            answer: { type: 'string' },
          },
          required: ['question', 'answer'],
        },
      },
      ogTitle: { type: 'string' },
      ogDescription: { type: 'string' },
      canonicalSuggestion: { type: 'string' },
      internalLinks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            url: { type: 'string' },
          },
          required: ['url'],
        },
      },
      robots: { type: 'string' },
    },
    required: ['metaTitle', 'metaDescription', 'h1', 'directAnswer', 'aiSummary'],
  };

  if (targetType === 'article') {
    schema.properties.excerpt = { type: 'string' };
    schema.properties.content = { type: 'string' };
    schema.properties.slugSuggestion = { type: 'string' };
    schema.properties.tags = { type: 'array', items: { type: 'string' } };
    schema.required.push('excerpt', 'content', 'slugSuggestion');
  }

  return schema;
};

const buildResponseFormat = (targetType = 'page') => ({
  type: 'text',
  mime_type: 'application/json',
  schema: buildAeoJsonSchema(targetType),
});

const extractInteractionText = (payload = {}) => {
  if (payload.output_text) return String(payload.output_text);

  const texts = [];
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  for (const step of steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const part of step.content) {
      if (part?.type === 'text' && part.text) texts.push(String(part.text));
    }
  }

  if (texts.length) return texts.join('\n').trim();
  return '';
};

/** POST background interaction, then poll until output is ready */
const createGeminiInteraction = async ({ body, apiKey, timeoutMs = GEMINI_REQUEST_TIMEOUT_MS }) => {
  const deadlineMs = Date.now() + timeoutMs;

  const response = await fetchGemini(
    INTERACTIONS_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': GEMINI_API_REVISION,
      },
      body: JSON.stringify({ ...body, background: true }),
    },
    Math.min(GEMINI_POST_TIMEOUT_MS, timeoutMs)
  );

  const payload = await parseGeminiResponseBody(response);
  if (!response.ok) throwGeminiHttpError(response, payload);

  if (payload.status === 'completed' || payload.status === 'failed' || payload.status === 'incomplete') {
    return payload;
  }

  if (extractInteractionText(payload)) {
    return { ...payload, status: payload.status || 'completed' };
  }

  if (!payload?.id) {
    const err = new Error('Gemini did not return an interaction id');
    err.statusCode = 502;
    throw err;
  }

  return pollInteractionUntilDone(payload.id, apiKey, deadlineMs);
};

/**
 * Classic generateContent API — works with standard AI Studio keys when
 * Interactions API returns 402/404/501 or returns non-JSON / truncated output.
 */
const generateWithContentApi = async ({
  apiKey,
  model,
  systemInstruction,
  userInput,
  maxOutputTokens = 4096,
  timeoutMs = GEMINI_REQUEST_TIMEOUT_MS,
  targetType = 'page',
}) => {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const postGenerate = async (generationConfig) => {
    const response = await fetchGemini(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: userInput }] }],
          generationConfig,
        }),
      },
      timeoutMs
    );
    const payload = await parseGeminiResponseBody(response);
    return { response, payload };
  };

  // Prefer schema + no thinking so output is valid JSON and not eaten by thoughts
  const configs = [
    {
      temperature: 0.4,
      maxOutputTokens,
      responseMimeType: 'application/json',
      responseSchema: buildAeoJsonSchema(targetType),
      thinkingConfig: { thinkingBudget: 0 },
    },
    {
      temperature: 0.4,
      maxOutputTokens,
      responseMimeType: 'application/json',
      responseSchema: buildAeoJsonSchema(targetType),
    },
    {
      temperature: 0.4,
      maxOutputTokens,
      responseMimeType: 'application/json',
    },
  ];

  let payload = null;
  let lastError = null;
  for (const generationConfig of configs) {
    const { response, payload: next } = await postGenerate(generationConfig);
    if (response.ok) {
      payload = next;
      break;
    }
    lastError = { response, payload: next };
    const msg = next?.error?.message || '';
    // Retry without unsupported fields (thinkingConfig / responseSchema on some models)
    if (
      response.status === 400 &&
      /thinking|schema|response_schema|unknown name|invalid/i.test(msg)
    ) {
      continue;
    }
    throwGeminiHttpError(response, next);
  }
  if (!payload) {
    throwGeminiHttpError(lastError.response, lastError.payload);
  }

  const candidate = payload?.candidates?.[0];
  const finishReason = candidate?.finishReason || candidate?.finish_reason || '';
  // Skip thought parts — only use visible model text
  const rawText =
    (Array.isArray(candidate?.content?.parts)
      ? candidate.content.parts
          .filter((p) => p?.text && !p.thought)
          .map((p) => p.text)
          .join('\n')
      : '') || '';

  if (!rawText.trim()) {
    const err = new Error(
      finishReason === 'MAX_TOKENS'
        ? 'Gemini ran out of output tokens before finishing JSON. Increase max output tokens in AEO settings and try again.'
        : 'Gemini returned empty content'
    );
    err.statusCode = 502;
    throw err;
  }

  if (finishReason === 'MAX_TOKENS') {
    console.warn('[Gemini] generateContent finishReason=MAX_TOKENS — attempting truncated JSON repair');
  }

  const usageMeta = payload?.usageMetadata || {};
  return {
    rawText,
    finishReason,
    usage: {
      promptTokens: usageMeta.promptTokenCount || 0,
      outputTokens: usageMeta.candidatesTokenCount || 0,
      totalTokens: usageMeta.totalTokenCount || 0,
    },
  };
};

const parseInteractionPayload = (payload = {}) => {
  const chunks = [];
  if (payload.output_text) chunks.push(String(payload.output_text));

  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  for (const step of steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const part of step.content) {
      if (part?.type === 'text' && part.text) chunks.push(String(part.text));
    }
  }

  const outputs = Array.isArray(payload.outputs) ? payload.outputs : [];
  for (const out of outputs) {
    if (out?.text) chunks.push(String(out.text));
    if (Array.isArray(out?.content)) {
      for (const part of out.content) {
        if (part?.text) chunks.push(String(part.text));
      }
    }
  }

  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    try {
      return validateAeoPayload(parseGeminiJson(chunks[i]));
    } catch {
      /* try earlier chunk */
    }
  }

  const combined = chunks.join('\n').trim();
  if (combined) return validateAeoPayload(parseGeminiJson(combined));

  throw new Error('Gemini response did not contain JSON');
};

const escapeHtml = (s = '') =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const plainTextLength = (html = '') =>
  String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;

/** Quill-friendly justified paragraphs */
const justifyArticleHtml = (html = '') =>
  String(html || '').replace(/<p(\s[^>]*)?>/gi, (full, attrs = '') => {
    const a = attrs || '';
    if (/ql-align-/i.test(a)) return full;
    if (/class\s*=/i.test(a)) {
      return full.replace(/class\s*=\s*(["'])([^"']*)\1/i, (_m, q, cls) => `class=${q}${cls} ql-align-justify${q}`);
    }
    return '<p class="ql-align-justify">';
  });

/**
 * Build a full news-style HTML body: lead + sections + FAQs + key points.
 * Expands short Gemini `content` by aggregating headings / faqs / summary.
 */
const aggregateArticleHtml = (data = {}, language = 'ta') => {
  const content = String(data.content || '').trim();
  const headings = Array.isArray(data.headings) ? data.headings.filter(Boolean) : [];
  const faqs = Array.isArray(data.faqs)
    ? data.faqs.filter((f) => f?.question && f?.answer)
    : [];
  const entities = Array.isArray(data.entities) ? data.entities.filter(Boolean) : [];
  const keyPointsLabel = language === 'ta' ? 'முக்கிய அம்சங்கள்' : 'Key points';
  const hasStructure = /<h2|<h3|<ul|<ol/i.test(content);

  if (plainTextLength(content) >= 1400 && hasStructure) {
    return justifyArticleHtml(content);
  }

  const parts = [];
  if (data.directAnswer) {
    parts.push(
      `<p class="ql-align-justify"><strong>${escapeHtml(data.directAnswer)}</strong></p>`
    );
  }

  if (content) {
    parts.push(justifyArticleHtml(content));
  } else if (data.aiSummary) {
    parts.push(`<p class="ql-align-justify">${escapeHtml(data.aiSummary)}</p>`);
  }

  const usedFaq = new Set();
  headings.forEach((heading, idx) => {
    parts.push(`<h2>${escapeHtml(heading)}</h2>`);
    const matchIdx = faqs.findIndex(
      (f, i) =>
        !usedFaq.has(i) &&
        (String(f.question).includes(String(heading).slice(0, 10)) ||
          String(heading).includes(String(f.question).slice(0, 10)))
    );
    const faqIdx = matchIdx >= 0 ? matchIdx : !usedFaq.has(idx) && faqs[idx] ? idx : -1;
    if (faqIdx >= 0) {
      usedFaq.add(faqIdx);
      parts.push(`<p class="ql-align-justify">${escapeHtml(faqs[faqIdx].answer)}</p>`);
    }
  });

  faqs.forEach((f, i) => {
    if (usedFaq.has(i)) return;
    parts.push(`<h2>${escapeHtml(f.question)}</h2>`);
    parts.push(`<p class="ql-align-justify">${escapeHtml(f.answer)}</p>`);
  });

  if (entities.length) {
    parts.push(`<h2>${keyPointsLabel}</h2>`);
    parts.push(
      `<ul>${entities
        .slice(0, 8)
        .map((e) => `<li>${escapeHtml(e)}</li>`)
        .join('')}</ul>`
    );
  }

  return parts.filter(Boolean).join('\n');
};

const buildSystemPrompt = (language = 'ta', targetType = 'page') => {
  const langLabel = language === 'ta' ? 'Tamil (தமிழ்)' : 'English';
  const articleNote =
    targetType === 'article'
      ? `
This output is for the Add/Edit Article form. Populate every field for the given topic.
- h1: strong news headline
- excerpt: 1-2 sentence summary
- content: FULL news article HTML (NOT a short blurb). Target 900–1600 characters of visible text (or ~5–8 paragraphs).
  Structure content exactly like this (Quill-compatible HTML):
  1) Opening lead <p class="ql-align-justify"><strong>...</strong></p>
  2) 2–3 more <p class="ql-align-justify">...</p> body paragraphs with facts/context
  3) At least 3 <h2> question-style section headings, each followed by 1–2 justified paragraphs
  4) One <ul><li>...</li></ul> bullet list of key points (4–6 items)
  5) Optional closing <p class="ql-align-justify">...</p>
  Use <strong> for key names/places. Do NOT use markdown. Do NOT leave empty headings.
- slugSuggestion: English URL-safe slug only (no Tamil/Tanglish)
- tags: 3-5 tags; faqs: exactly 3 items with useful answers; omit jsonLd`
      : '';

  return `You are an expert SEO, AEO (Answer Engine Optimization), and GEO (Generative Engine Optimization) specialist for a Tamil news portal "The Great India News".
${articleNote}
CRITICAL OUTPUT RULES:
- Return ONLY one valid JSON object.
- Do NOT wrap in markdown code fences.
- Do NOT add any text, explanation, or commentary before or after the JSON.
- The response MUST start with { and end with }.
${targetType === 'article' ? '- For article "content", write a COMPLETE structured news body (long form). Keep other SEO fields reasonably concise.' : '- Keep SEO strings concise so the JSON fits in one response.'}

Required JSON schema:
{
  "metaTitle": "string 30-60 chars",
  "metaDescription": "string 120-160 chars",
  "focusKeyword": "string",
  "secondaryKeywords": ["string"],
  "h1": "string",
  "headings": ["question-style H2/H3"],
  "directAnswer": "concise AEO answer 40-300 chars for AI Overviews",
  "aiSummary": "GEO-friendly factual summary 2-4 sentences with clear attribution",
  "entities": ["named entities"],
  "faqs": [{"question":"string","answer":"string"}],
  "ogTitle": "string",
  "ogDescription": "string",
  "canonicalSuggestion": "path like /news/slug",
  "internalLinks": [{"label":"string","url":"/path"}],
  "robots": "index,follow"${targetType === 'article' ? `,
  "excerpt": "short article summary",
  "content": "full HTML article body with justified paragraphs, h2 sections, and a bullet list",
  "slugSuggestion": "url-safe-slug",
  "tags": ["tag1", "tag2"]` : ''}
}
Content rules:
- Primary content language: ${langLabel}.
- Include 3 FAQs suitable for FAQPage schema.
- Headings should be conversational / question-style for AEO.
- Entities should be real people, places, organizations, topics.
- Internal links should use plausible site paths (/politics, /tamil-nadu, /news/...).
- jsonLd is optional; omit it to keep the response fast.
- Do not invent unverifiable live facts; keep news framing general when context is thin.`;
};

/**
 * Call Gemini Interactions API (v1beta).
 * @returns {{ data: object, usage: object, model: string, latencyMs: number, rawText: string }}
 */
export const generateAeoGeoContent = async ({
  topic,
  context = {},
  config = {},
  apiKey,
}) => {
  const key = apiKey || (await resolveGeminiApiKey()).key;
  if (!key) {
    const err = new Error('Gemini API key is not configured. Add GEMINI_API_KEY or set it in AEO settings.');
    err.statusCode = 400;
    throw err;
  }

  const model = resolveGeminiModel(config.geminiModel || 'gemini-3.6-flash');
  const language = config.geminiLanguage || 'ta';
  const targetType = context.targetType || 'page';
  const maxOutputTokens = Number(config.geminiMaxOutputTokens ?? 4096);
  const configuredThinking = ['minimal', 'low', 'medium', 'high'].includes(config.geminiThinkingLevel)
    ? config.geminiThinkingLevel
    : 'medium';
  const thinkingLevel =
    targetType === 'article' || targetType === 'preview' ? 'minimal' : configuredThinking;
  // Full article HTML needs a large budget (thinking+Tamil JSON used to truncate at 1024)
  const effectiveMaxTokens =
    targetType === 'article'
      ? Math.max(maxOutputTokens, 8192)
      : Math.max(maxOutputTokens, 2048);
  const requestTimeoutMs =
    targetType === 'article' ? Math.max(GEMINI_REQUEST_TIMEOUT_MS, 120000) : GEMINI_REQUEST_TIMEOUT_MS;

  const userInput = [
    `Topic / page title: ${topic}`,
    context.path ? `Page path: ${context.path}` : '',
    context.pageType ? `Page type: ${context.pageType}` : '',
    context.excerpt ? `Excerpt: ${context.excerpt}` : '',
    context.contentSnippet ? `Content snippet: ${String(context.contentSnippet).slice(0, 4000)}` : '',
    context.focusKeyword ? `Preferred focus keyword: ${context.focusKeyword}` : '',
    targetType === 'article'
      ? 'Target: news article editor. Return one JSON object only (no markdown). Write LONG structured HTML in "content" (lead + body paragraphs + 3 h2 sections + bullet key points). Justify paragraphs with class="ql-align-justify".'
      : 'Generate complete AEO/GEO optimization package as JSON.',
  ]
    .filter(Boolean)
    .join('\n');

  const started = Date.now();
  const systemInstruction = buildSystemPrompt(language, targetType);

  const runGenerateContentFallback = async (reason) => {
    console.warn('[Gemini] Falling back to generateContent (%s)', reason);
    const fallback = await generateWithContentApi({
      apiKey: key,
      model,
      systemInstruction,
      userInput,
      maxOutputTokens: effectiveMaxTokens,
      timeoutMs: requestTimeoutMs,
      targetType,
    });
    return {
      rawText: fallback.rawText,
      usage: fallback.usage,
      data: validateAeoPayload(parseGeminiJson(fallback.rawText)),
    };
  };

  let data;
  let usage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };
  let rawText = '';

  try {
    const payload = await createGeminiInteraction({
      apiKey: key,
      timeoutMs: requestTimeoutMs,
      body: {
        model,
        input: userInput,
        system_instruction: systemInstruction,
        response_format: buildResponseFormat(targetType),
        generation_config: {
          max_output_tokens: effectiveMaxTokens,
          thinking_level: thinkingLevel,
        },
      },
    });

    if (payload.status === 'failed') {
      const msg = payload?.error?.message || 'Gemini interaction failed';
      const err = new Error(msg);
      err.statusCode = 502;
      throw err;
    }

    rawText = extractInteractionText(payload);

    if (!rawText && payload.status !== 'completed') {
      const err = new Error(
        payload.status === 'incomplete'
          ? 'Gemini returned incomplete content (try increasing max output tokens)'
          : 'Gemini returned empty content'
      );
      err.statusCode = 502;
      throw err;
    }

    try {
      data = rawText ? validateAeoPayload(parseGeminiJson(rawText)) : parseInteractionPayload(payload);
    } catch (parseError) {
      try {
        data = parseInteractionPayload(payload);
      } catch {
        // Non-JSON / truncated Interactions output → generateContent (structured JSON)
        const fb = await runGenerateContentFallback(
          parseError.message || 'Interactions JSON parse failed'
        );
        rawText = fb.rawText;
        usage = fb.usage;
        data = fb.data;
      }
    }

    if (!data) {
      const err = new Error('Gemini response did not contain JSON');
      err.statusCode = 502;
      throw err;
    }

    if (!usage.totalTokens) {
      const usageMeta = payload?.usage || {};
      usage = {
        promptTokens: usageMeta.total_input_tokens || 0,
        outputTokens: usageMeta.total_output_tokens || 0,
        totalTokens: usageMeta.total_tokens || 0,
      };
    }
    rawText = rawText || JSON.stringify(data);
  } catch (interactionErr) {
    const code = interactionErr.statusCode || 0;
    const msg = interactionErr.message || '';
    const shouldFallback =
      [402, 404, 501, 502, 504].includes(code) ||
      /402|billing|payment|not found|not supported|did not contain JSON|empty content|incomplete content|timed out/i.test(
        msg
      );

    if (!shouldFallback) throw interactionErr;

    try {
      const fb = await runGenerateContentFallback(code || msg);
      rawText = fb.rawText;
      usage = fb.usage;
      data = fb.data;
    } catch (fallbackErr) {
      // Prefer the more specific parse/token message for the UI
      if (/did not contain JSON|MAX_TOKENS|empty content/i.test(fallbackErr.message || '')) {
        fallbackErr.statusCode = fallbackErr.statusCode || 502;
        throw fallbackErr;
      }
      throw interactionErr;
    }
  }

  const latencyMs = Date.now() - started;

  return {
    data: normalizeGenerated(data, { targetType, language }),
    usage,
    model,
    latencyMs,
    rawText,
  };
};

const normalizeGenerated = (data = {}, { targetType = 'page', language = 'ta' } = {}) => {
  const faqs = Array.isArray(data.faqs)
    ? data.faqs
        .filter((f) => f?.question && f?.answer)
        .map((f) => ({ question: String(f.question), answer: String(f.answer) }))
    : [];
  const headings = Array.isArray(data.headings) ? data.headings : [];
  const entities = Array.isArray(data.entities) ? data.entities : [];
  const base = {
    metaTitle: data.metaTitle || data.seoTitle || '',
    metaDescription: data.metaDescription || '',
    focusKeyword: data.focusKeyword || '',
    secondaryKeywords: Array.isArray(data.secondaryKeywords) ? data.secondaryKeywords : [],
    h1: data.h1 || '',
    headings,
    directAnswer: data.directAnswer || '',
    aiSummary: data.aiSummary || '',
    entities,
    faqs,
    ogTitle: data.ogTitle || data.metaTitle || '',
    ogDescription: data.ogDescription || data.metaDescription || '',
    canonicalSuggestion: data.canonicalSuggestion || '',
    internalLinks: Array.isArray(data.internalLinks)
      ? data.internalLinks
          .filter((l) => l?.url)
          .map((l) => ({ label: l.label || l.url, url: l.url }))
      : [],
    jsonLd: data.jsonLd && typeof data.jsonLd === 'object' ? data.jsonLd : null,
    robots: data.robots || 'index,follow',
    excerpt: data.excerpt || data.metaDescription || '',
    content: data.content || '',
    slugSuggestion: data.slugSuggestion || '',
    tags: Array.isArray(data.tags) ? data.tags : [],
  };

  if (targetType === 'article') {
    base.content = aggregateArticleHtml(base, language);
  }

  return base;
};

export const testGeminiConnection = async (config = {}) => {
  const { key, source } = await resolveGeminiApiKey();
  if (!key) {
    return { ok: false, source, message: 'No API key configured' };
  }
  try {
    const result = await generateAeoGeoContent({
      topic: 'Tamil Nadu news portal connectivity test',
      context: { pageType: 'home', path: '/' },
      config: { ...config, geminiMaxOutputTokens: 512 },
      apiKey: key,
    });
    return {
      ok: true,
      source,
      model: result.model,
      latencyMs: result.latencyMs,
      maskedKey: maskApiKey(key),
    };
  } catch (error) {
    return {
      ok: false,
      source,
      maskedKey: maskApiKey(key),
      message: error.message,
    };
  }
};
