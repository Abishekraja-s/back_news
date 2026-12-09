import Article from '../models/Article.js';
import GoogleNewsItem from '../models/GoogleNewsItem.js';
import { ARTICLE_STATUS } from '../config/constants.js';
import { getArticlePublicUrl } from '../utils/articleUrls.js';

const SITE_NAME = 'The Great India News';
const FALLBACK_TITLE = 'The Great India News - தி கிரேட் இந்தியா நியூஸ்';
const FALLBACK_DESCRIPTION = 'Latest Tamil news from Tamil Nadu, India and World.';

const escapeHtml = (s = '') =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const stripHtml = (s = '') =>
  String(s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const stripImageQuery = (u = '') => {
  try {
    const parsed = new URL(u);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return String(u || '').split('?')[0].split('#')[0];
  }
};

/** Public site (article canonical / page links) */
const getSiteUrl = () =>
  (process.env.PUBLIC_SITE_URL || process.env.CLIENT_URL || 'https://www.thegreatindianews.com')
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');

/**
 * Host that serves Netlify /og/img proxy.
 * www must be attached to the Netlify site for /og/*; until then use netlify.app.
 */
const getOgProxyHost = () => {
  const fromEnv = String(process.env.OG_PROXY_HOST || '').trim().replace(/\/$/, '');
  // Never use www — /og/img 404s until custom domain DNS points at Netlify
  if (fromEnv && /thegreatindianews\.com/i.test(fromEnv) && !/netlify\.app/i.test(fromEnv)) {
    return 'https://thegreatindianews.netlify.app';
  }
  if (fromEnv) return fromEnv;
  return 'https://thegreatindianews.netlify.app';
};

const getApiPublicUrl = (req) => {
  const fromEnv = (
    process.env.PUBLIC_API_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    'https://news-backend-pxp9-a6j6.onrender.com'
  ).replace(/\/$/, '');
  if (fromEnv) return fromEnv;
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  const host = req.get('x-forwarded-host') || req.get('host');
  // Never emit localhost image URLs for social crawlers
  if (!host || /localhost|127\.0\.0\.1/i.test(host)) {
    return 'https://news-backend-pxp9-a6j6.onrender.com';
  }
  return `${proto}://${host}`.replace(/^http:/i, 'https:');
};

const toBase64Url = (s) =>
  Buffer.from(String(s), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const isWeakImage = (u = '') => !u || /default-og-image\.jpg/i.test(u);

/** Prefer real featuredImage over default ogImage; picsum is proxied via /og/img. */
const pickShareImage = (ogImage, featuredImage) => {
  const og = String(ogImage || '').trim();
  const feat = String(featuredImage || '').trim();
  if (feat && !isWeakImage(feat)) return feat;
  if (og && !isWeakImage(og)) return og;
  if (feat) return feat;
  return og;
};

/** Absolute HTTPS image URL for WhatsApp / Facebook / Telegram crawlers */
export const toAbsoluteImageUrl = (image, req, seed = 'news') => {
  const ogHost = getOgProxyHost();
  const fallback = `${ogHost}/assets/images/default-og-image.jpg`;
  if (!image || !String(image).trim()) return fallback;
  let img = String(image).trim();
  if (/^http:\/\//i.test(img)) img = img.replace(/^http:/i, 'https:');
  if (/^https:\/\/(localhost|127\.0\.0\.1)/i.test(img)) {
    const path = img.replace(/^https?:\/\/[^/]+/i, '');
    img = `${getApiPublicUrl(req)}${path}`;
  } else if (!/^https:\/\//i.test(img)) {
    const api = getApiPublicUrl(req);
    img = img.startsWith('/') ? `${api}${img}` : `${api}/${img}`;
  }
  // WhatsApp often rejects og:image URLs with query strings
  img = stripImageQuery(img);
  // Never use www for /og/img (404 until DNS → Netlify)
  img = img.replace(/https?:\/\/(www\.)?thegreatindianews\.com/gi, ogHost);
  if (!img.startsWith('https://')) return fallback;
  if (img.startsWith(ogHost)) return img;
  // Own uploads only — third-party CDNs (tv9 etc.) break many WhatsApp scrapes
  if (img.includes('onrender.com') && img.includes('/uploads/') && !/picsum\.photos/i.test(img)) {
    return img;
  }
  const api = getApiPublicUrl(req);
  if (img.includes(`${api}/api/share/img/`)) return img;
  // ALL external → Render path proxy (JPEG, no ?query) — same host as working crime images
  return `${api}/api/share/img/${toBase64Url(img)}.jpg`;
};

const BOT_RE =
  /whatsapp|facebookexternalhit|Facebot|Twitterbot|TelegramBot|Slackbot|LinkedInBot|Discordbot|SkypeUriPreview|bot|crawler|spider|preview/i;

const renderShareHtml = ({ title, description, image, pageUrl, siteName, shareUrl }, { redirect = true } = {}) => {
  const t = escapeHtml(title || FALLBACK_TITLE);
  const d = escapeHtml((description || FALLBACK_DESCRIPTION).slice(0, 200));
  const img = escapeHtml(image);
  const article = escapeHtml(pageUrl);
  const ogUrl = escapeHtml(shareUrl || pageUrl);
  const site = escapeHtml(siteName || SITE_NAME);
  const redirectBits = redirect
    ? `
  <meta http-equiv="refresh" content="1;url=${article}" />
  <script>setTimeout(function(){location.replace(${JSON.stringify(pageUrl)});},800);</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="ta">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${t} | ${site}</title>
  <link rel="canonical" href="${article}" />

  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="${site}" />
  <meta property="og:title" content="${t}" />
  <meta property="og:description" content="${d}" />
  <meta property="og:url" content="${ogUrl}" />
  <meta property="og:image" content="${img}" />
  <meta property="og:image:secure_url" content="${img}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${t}" />
  <meta property="og:locale" content="ta_IN" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${t}" />
  <meta name="twitter:description" content="${d}" />
  <meta name="twitter:image" content="${img}" />
${redirectBits}
</head>
<body>
  <h1>${t}</h1>
  <p>${d}</p>
  <img src="${img}" alt="${t}" width="1200" height="630" />
  <p><a href="${article}">Continue to article →</a></p>
</body>
</html>`;
};

const resolveShareMeta = async (slug, req) => {
  const article = await Article.findOne({
    slug,
    status: ARTICLE_STATUS.PUBLISHED,
  })
    .select(
      'title excerpt content featuredImage ogImage ogTitle ogDescription metaDescription slug canonicalUrl category'
    )
    .populate({ path: 'category', select: 'slug' })
    .lean();

  if (article) {
    const title = article.ogTitle || article.title || FALLBACK_TITLE;
    const description =
      article.ogDescription ||
      article.metaDescription ||
      article.excerpt ||
      stripHtml(article.content).slice(0, 180) ||
      FALLBACK_DESCRIPTION;
    // Always use our site article URL for social previews (not external source canonical)
    const pageUrl = getArticlePublicUrl(article, getSiteUrl());
    return {
      title,
      description,
      image: toAbsoluteImageUrl(
        pickShareImage(article.ogImage, article.featuredImage),
        req,
        article.slug
      ),
      slug: article.slug,
      url: pageUrl,
    };
  }

  const gNews = await GoogleNewsItem.findOne({ slug, status: 'published' })
    .select('title description excerpt content image slug')
    .lean();

  if (!gNews) return null;

  return {
    title: gNews.title || FALLBACK_TITLE,
    description:
      gNews.excerpt ||
      gNews.description ||
      stripHtml(gNews.content || '').slice(0, 180) ||
      FALLBACK_DESCRIPTION,
    image: toAbsoluteImageUrl(gNews.image, req, gNews.slug || slug),
    slug: gNews.slug || slug,
    url: `${getSiteUrl()}/news/${gNews.slug || slug}`,
  };
};

/** GET /share/news/:slug — crawler HTML with full OG + Twitter tags */
export const shareNewsArticle = async (req, res, next) => {
  try {
    const meta = await resolveShareMeta(req.params.slug, req);
    if (!meta) {
      return res
        .status(404)
        .type('html')
        .send('<!DOCTYPE html><title>Not found</title><h1>Article not found</h1>');
    }

    const ua = req.get('user-agent') || '';
    const isBot = BOT_RE.test(ua);
    const site = getSiteUrl();
    const ogHost = getOgProxyHost();
    // Prefer Netlify OG URL for og:url (WhatsApp fails on onrender.com previews)
    const shareUrl = `${ogHost}/og/news/${encodeURIComponent(meta.slug)}`;

    res
      .status(200)
      .type('html')
      .set('Cache-Control', 'public, max-age=60, must-revalidate')
      .send(
        renderShareHtml(
          {
            title: meta.title,
            description: meta.description,
            image: meta.image,
            pageUrl: meta.url || `${site}/news/${meta.slug}`,
            shareUrl,
            siteName: SITE_NAME,
          },
          // Instant redirect breaks WhatsApp — never redirect crawlers
          { redirect: !isBot }
        )
      );
  } catch (error) {
    next(error);
  }
};

const fromBase64Url = (token = '') => {
  const cleaned = String(token)
    .replace(/\.jpe?g$/i, '')
    .replace(/\.png$/i, '')
    .replace(/\.webp$/i, '')
    .trim();
  const b64 = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  return Buffer.from(b64 + pad, 'base64').toString('utf8');
};

/**
 * GET /api/share/img?url=  OR  /api/share/img/:token.jpg
 * Path form is WhatsApp-safe (no query string). Converts to JPEG when needed.
 */
export const proxyShareImage = async (req, res) => {
  let raw = String(req.query.url || '').trim();
  if (!raw && req.params?.token) {
    try {
      raw = fromBase64Url(req.params.token);
    } catch {
      return res.status(400).type('text').send('Invalid token');
    }
  }
  let target;
  try {
    target = new URL(raw);
  } catch {
    return res.status(400).type('text').send('Invalid url');
  }
  if (!/^https?:$/i.test(target.protocol)) {
    return res.status(400).type('text').send('Only http(s) allowed');
  }

  try {
    const referer = `${target.origin}/`;
    const upstream = await fetch(target.toString(), {
      headers: {
        Accept: 'image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: referer,
      },
      redirect: 'follow',
    });
    if (!upstream.ok) {
      return res.status(upstream.status).type('text').send('Upstream image error');
    }

    let buf = Buffer.from(await upstream.arrayBuffer());
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isWebp =
      buf.length >= 12 &&
      buf[0] === 0x52 &&
      buf[1] === 0x49 &&
      buf[2] === 0x46 &&
      buf[3] === 0x46 &&
      buf[8] === 0x57 &&
      buf[9] === 0x45 &&
      buf[10] === 0x42 &&
      buf[11] === 0x50;

    // Always JPEG for WhatsApp (URL ends in .jpg; PNG/WebP bodies get dropped)
    let contentType = 'image/jpeg';
    if (!isJpeg) {
      try {
        const sharp = (await import('sharp')).default;
        buf = await sharp(buf)
          .rotate()
          .resize({ width: 1200, height: 630, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 85, mozjpeg: true })
          .toBuffer();
        contentType = 'image/jpeg';
      } catch {
        if (isPng) contentType = 'image/png';
        else if (isWebp) contentType = 'image/webp';
        else {
          return res.status(415).type('text').send('Not an image');
        }
      }
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).type('text').send(`Proxy failed: ${err.message}`);
  }
};

/** GET /api/share/news/:slug/meta — JSON for edge / debugging */
export const shareNewsMeta = async (req, res, next) => {
  try {
    const meta = await resolveShareMeta(req.params.slug, req);
    if (!meta) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }
    res.json({
      success: true,
      data: {
        title: meta.title,
        description: meta.description,
        image: meta.image,
        url: meta.url,
        siteName: SITE_NAME,
        og: {
          'og:title': meta.title,
          'og:description': meta.description,
          'og:image': meta.image,
          'og:url': `${getOgProxyHost()}/og/news/${encodeURIComponent(meta.slug)}`,
          'og:type': 'article',
          'og:site_name': SITE_NAME,
        },
        twitter: {
          'twitter:card': 'summary_large_image',
          'twitter:title': meta.title,
          'twitter:description': meta.description,
          'twitter:image': meta.image,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};
