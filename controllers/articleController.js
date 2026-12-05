import mongoose from 'mongoose';
import Article from '../models/Article.js';
import Author from '../models/Author.js';
import '../models/Category.js';
import { sanitizeContent } from '../utils/sanitize.js';
import { generateSlug, isTanglishSlug, paginate, findBySlugFlexible } from '../utils/helpers.js';
import { ARTICLE_STATUS, ROLES } from '../config/constants.js';
import { invalidateRssCache } from '../services/rssFeedService.js';
import {
  translateNewsToTamil,
  translateTextToTamil,
  translateHtmlToTamil,
  hasTamil,
  isMostlyEnglish,
} from '../services/rssTranslateService.js';
import { buildRssAeoFields } from '../utils/rssAeoFields.js';

/** AUTHOR may set only these; publish/trash is admin-only after review */
const AUTHOR_WRITABLE_STATUSES = [ARTICLE_STATUS.DRAFT, ARTICLE_STATUS.PENDING];
/** AUTHOR may view these (own articles) including after admin publish/reject */
const AUTHOR_VISIBLE_STATUSES = [
  ARTICLE_STATUS.DRAFT,
  ARTICLE_STATUS.PENDING,
  ARTICLE_STATUS.PUBLISHED,
  ARTICLE_STATUS.TRASH,
];

const isAuthorRole = (user) => user?.role === ROLES.AUTHOR;

const getLinkedAuthorIds = async (userId) => {
  if (!userId) return [];
  const rows = await Author.find({ user: userId }).select('_id').lean();
  return rows.map((r) => r._id);
};

/** AUTHOR may access if they created it or their linked Author byline is on the article. */
const assertAuthorOwnsArticle = async (user, article) => {
  if (!isAuthorRole(user)) return true;
  if (article?.createdBy?.toString() === user._id.toString()) return true;
  const authorId = article?.author?._id || article?.author;
  if (!authorId) return false;
  const linked = await Author.exists({ _id: authorId, user: user._id });
  return Boolean(linked);
};

const clampAuthorStatus = (status) => {
  if (AUTHOR_WRITABLE_STATUSES.includes(status)) return status;
  return ARTICLE_STATUS.DRAFT;
};

const buildAuthorOwnFilter = async (userId) => {
  const linkedAuthorIds = await getLinkedAuthorIds(userId);
  return {
    $or: [
      { createdBy: userId },
      ...(linkedAuthorIds.length ? [{ author: { $in: linkedAuthorIds } }] : []),
    ],
  };
};

const MUST_READ_POPULATE = {
  path: 'mustReadArticles',
  select: 'title slug featuredImage imageAlt excerpt publishedAt status category',
  populate: { path: 'category', select: 'name nameTamil slug' },
};

const populateFields = [
  { path: 'category', select: 'name nameTamil slug' },
  { path: 'subCategory', select: 'name nameTamil slug' },
  { path: 'district', select: 'name nameTamil slug' },
  { path: 'author', select: 'name slug profileImage designation' },
  MUST_READ_POPULATE,
];

const MAX_MUST_READ = 10;

/** Normalize editor-picked Must Read article IDs (unique, valid, exclude self, capped). */
const sanitizeMustReadArticles = (raw, excludeId = null) => {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) return [];
  const exclude = excludeId ? String(excludeId) : null;
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String(item?._id || item || '').trim();
    if (!mongoose.Types.ObjectId.isValid(id)) continue;
    if (exclude && id === exclude) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_MUST_READ) break;
  }
  return out;
};

/** Build published filter with current time (do not cache Date at startup). */
const getPublishedQuery = () => ({
  status: ARTICLE_STATUS.PUBLISHED,
  $or: [
    { publishedAt: { $lte: new Date() } },
    { publishedAt: null },
    { publishedAt: { $exists: false } },
  ],
});

const ARTICLE_FLAG_KEYS = [
  'isFeatured',
  'isBreaking',
  'isLive',
  'isMustWatch',
  'isPopular',
  'isImportant',
];

/** Force checkbox flags to real booleans so homepage feeds can query them. */
const applyArticleFlags = (data = {}, body = {}) => {
  for (const key of ARTICLE_FLAG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      data[key] = body[key] === true || body[key] === 'true' || body[key] === 1 || body[key] === '1';
    }
  }
  return data;
};

/** Ensure PUBLISHED articles always have a usable publishedAt */
const applyPublishTimestamp = (data = {}, existing = null) => {
  if (data.publishedAt === '' || data.publishedAt === undefined) {
    delete data.publishedAt;
  }
  if (data.status !== ARTICLE_STATUS.PUBLISHED) return data;

  const current = data.publishedAt || existing?.publishedAt;
  const parsed = current ? new Date(current) : null;
  const invalid = !parsed || Number.isNaN(parsed.getTime());
  if (invalid) {
    data.publishedAt = new Date();
  }
  return data;
};

/** Admin table needs category/author only — never full content / must-read trees */
const listPopulateFields = [
  { path: 'category', select: 'name nameTamil slug' },
  { path: 'author', select: 'name slug' },
];

const ARTICLE_LIST_SELECT =
  'title slug status category author publishedAt views createdAt updatedAt featuredImage isBreaking isImportant isPopular isFeatured isLive isMustWatch';

export const getArticles = async (req, res, next) => {
  try {
    const { page, limit, skip } = paginate(req.query.page, req.query.limit);
    const query = {};

    if (req.query.status) query.status = req.query.status;
    if (req.query.category) query.category = req.query.category;
    if (req.query.author) query.author = req.query.author;
    if (req.query.district) query.district = req.query.district;

    const search = String(req.query.search || req.query.q || '').trim();
    if (search) {
      query.title = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }

    if (!req.user) {
      Object.assign(query, getPublishedQuery());
    } else if (isAuthorRole(req.user)) {
      // Authors only see their own articles (by createdBy or linked byline)
      if (query.status && !AUTHOR_VISIBLE_STATUSES.includes(query.status)) {
        return res.json({
          success: true,
          data: [],
          pagination: { page, limit, total: 0, pages: 0 },
        });
      }
      const own = await buildAuthorOwnFilter(req.user._id);
      Object.assign(query, own);
      if (!query.status) {
        query.status = { $in: AUTHOR_VISIBLE_STATUSES };
      }
    }

    const sort =
      query.status === ARTICLE_STATUS.PUBLISHED
        ? { publishedAt: -1, createdAt: -1 }
        : { createdAt: -1 };

    const [articles, total] = await Promise.all([
      Article.find(query)
        .select(ARTICLE_LIST_SELECT)
        .populate(listPopulateFields)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Article.countDocuments(query),
    ]);

    res.json({
      success: true,
      data: articles,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

export const getArticleBySlug = async (req, res, next) => {
  try {
    // Exact first, then near-miss Tanglish (nnnn vs nnn) so OG/share URLs still resolve
    let article = await findBySlugFlexible(
      Article,
      req.params.slug,
      getPublishedQuery()
    );
    if (article) {
      article = await Article.findById(article._id).populate(populateFields);
    }

    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }

    article.views += 1;
    await article.save({ validateBeforeSave: false });

    const data = article.toObject();
    // Public response only — do not persist this filter (would wipe draft links)
    if (Array.isArray(data.mustReadArticles)) {
      data.mustReadArticles = data.mustReadArticles.filter(
        (a) => a && a.status === ARTICLE_STATUS.PUBLISHED
      );
    }

    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const getArticleById = async (req, res, next) => {
  try {
    const article = await Article.findById(req.params.id).populate(populateFields);
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }
    if (!(await assertAuthorOwnsArticle(req.user, article))) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    res.json({ success: true, data: article });
  } catch (error) {
    next(error);
  }
};

export const getLatest = async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 10, 30);
    /** published (default) = real latest news; updated = recently touched, but not ancient seeds */
    const by = String(req.query.by || 'published').toLowerCase() === 'updated' ? 'updated' : 'published';
    const daysRaw = parseInt(req.query.days, 10);
    const days = Number.isFinite(daysRaw) ? Math.min(Math.max(daysRaw, 0), 90) : by === 'updated' ? 7 : 0;

    const query = { ...getPublishedQuery() };
    const now = new Date();

    if (by === 'updated') {
      const updatedSince = new Date(now.getTime() - (days || 7) * 24 * 60 * 60 * 1000);
      // Ignore seed/old posts that only got an updatedAt bump
      const publishedSince = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      query.updatedAt = { $gte: updatedSince };
      query.publishedAt = { $gte: publishedSince, $lte: now };
    } else if (days > 0) {
      const publishedSince = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      query.publishedAt = { $gte: publishedSince, $lte: now };
    }

    const sort =
      by === 'updated' ? { updatedAt: -1, publishedAt: -1 } : { publishedAt: -1, updatedAt: -1 };

    const articleSelect =
      'title slug excerpt featuredImage imageAlt category author publishedAt updatedAt';

    const fetchArticles = (q, s) =>
      Article.find(q)
        .populate(populateFields)
        .sort(s)
        .limit(limit)
        .select(articleSelect)
        .lean();

    let articles = await fetchArticles(query, sort);
    let usedDays = days;
    let fallback = false;

    // Fallback: empty "updated" window → newest published
    if (!articles.length && by === 'updated') {
      articles = await fetchArticles(getPublishedQuery(), {
        publishedAt: -1,
        updatedAt: -1,
      });
      fallback = true;
      usedDays = 0;
    }

    // Fallback: empty today/N-day window → last 7 days, then any latest
    if (!articles.length && by === 'published' && days > 0) {
      if (days < 7) {
        const weekSince = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        articles = await fetchArticles(
          {
            ...getPublishedQuery(),
            publishedAt: { $gte: weekSince, $lte: now },
          },
          { publishedAt: -1, updatedAt: -1 }
        );
        if (articles.length) {
          usedDays = 7;
          fallback = true;
        }
      }
      if (!articles.length) {
        articles = await fetchArticles(getPublishedQuery(), {
          publishedAt: -1,
          updatedAt: -1,
        });
        usedDays = 0;
        fallback = true;
      }
    }

    res.json({
      success: true,
      data: articles,
      meta: { by, days: usedDays, requestedDays: days, fallback },
    });
  } catch (error) {
    next(error);
  }
};

export const getFeatured = async (req, res, next) => {
  try {
    const articles = await Article.find({ ...getPublishedQuery(), isFeatured: true })
      .populate(populateFields)
      .sort({ publishedAt: -1 })
      .limit(5)
      .lean();

    res.json({ success: true, data: articles });
  } catch (error) {
    next(error);
  }
};

export const getMustWatch = async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 8, 20);
    const articles = await Article.find({ ...getPublishedQuery(), isMustWatch: true })
      .populate(populateFields)
      .sort({ publishedAt: -1 })
      .limit(limit)
      .lean();

    res.json({ success: true, data: articles });
  } catch (error) {
    next(error);
  }
};

/** Homepage Top Featured scroll — Breaking checkbox only (published; default all up to 50) */
export const getBreaking = async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 50);
    const published = getPublishedQuery();
    const articles = await Article.find({
      $and: [
        { status: published.status },
        { $or: published.$or },
        { isBreaking: true },
      ],
    })
      .populate(populateFields)
      .sort({ publishedAt: -1 })
      .limit(limit)
      .lean();

    res.json({ success: true, data: articles });
  } catch (error) {
    next(error);
  }
};

/** Homepage “முக்கிய செய்திகள்” — Important checkbox (published, limit 10) */
export const getImportant = async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 10, 20);
    const published = getPublishedQuery();
    const articles = await Article.find({
      $and: [
        { status: published.status },
        { $or: published.$or },
        { isImportant: true },
      ],
    })
      .populate(populateFields)
      .sort({ publishedAt: -1 })
      .limit(limit)
      .lean();

    res.json({ success: true, data: articles });
  } catch (error) {
    next(error);
  }
};

/** Homepage “பிரபலமான செய்திகள்” — Popular checkbox only (published, limit 5) */
export const getPopular = async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 5, 30);
    const published = getPublishedQuery();
    const select =
      'title slug excerpt featuredImage category author publishedAt views createdAt isPopular';

    const articles = await Article.find({
      $and: [
        { status: published.status },
        { $or: published.$or },
        { isPopular: true },
      ],
    })
      .select(select)
      .populate(populateFields)
      .sort({ publishedAt: -1 })
      .limit(limit)
      .lean();

    res.json({
      success: true,
      data: articles,
      meta: { source: 'popular' },
    });
  } catch (error) {
    next(error);
  }
};

export const getByCategory = async (req, res, next) => {
  try {
    const { page, limit, skip } = paginate(req.query.page, req.query.limit);
    const Category = (await import('../models/Category.js')).default;
    const category = await Category.findOne({ slug: req.params.slug });

    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    const query = { ...getPublishedQuery(), category: category._id };
    const [articles, total] = await Promise.all([
      Article.find(query).populate(populateFields).sort({ publishedAt: -1 }).skip(skip).limit(limit).lean(),
      Article.countDocuments(query),
    ]);

    res.json({
      success: true,
      category,
      data: articles,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

export const getByDistrict = async (req, res, next) => {
  try {
    const { page, limit, skip } = paginate(req.query.page, req.query.limit);
    const Category = (await import('../models/Category.js')).default;
    const slug = String(req.params.district || '').toLowerCase();

    // அனைத்தும் — news from every district (Ariyalur, Chennai, …) + district category
    if (slug === 'all') {
      const [districtCats, districtCategory] = await Promise.all([
        Category.find({ isDistrict: true, status: 'active' }).select('_id').lean(),
        Category.findOne({ slug: 'district', isDistrict: { $ne: true } }).select('_id').lean(),
      ]);
      const districtIds = districtCats.map((d) => d._id);
      const or = [];
      if (districtIds.length) or.push({ district: { $in: districtIds } });
      if (districtCategory?._id) or.push({ category: districtCategory._id });
      if (!or.length) {
        return res.json({
          success: true,
          district: { slug: 'all', name: 'All Districts', nameTamil: 'அனைத்து மாவட்டம்' },
          data: [],
          pagination: { page, limit, total: 0, pages: 0 },
        });
      }
      const query = { ...getPublishedQuery(), $or: or };
      const [articles, total] = await Promise.all([
        Article.find(query)
          .populate(populateFields)
          .sort({ publishedAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Article.countDocuments(query),
      ]);
      return res.json({
        success: true,
        district: { slug: 'all', name: 'All Districts', nameTamil: 'அனைத்து மாவட்டம்' },
        data: articles,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      });
    }

    const district = await Category.findOne({ slug, isDistrict: true });

    if (!district) {
      return res.status(404).json({ success: false, message: 'District not found' });
    }

    const query = { ...getPublishedQuery(), district: district._id };
    const [articles, total] = await Promise.all([
      Article.find(query).populate(populateFields).sort({ publishedAt: -1 }).skip(skip).limit(limit).lean(),
      Article.countDocuments(query),
    ]);

    res.json({
      success: true,
      district,
      data: articles,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

export const searchArticles = async (req, res, next) => {
  try {
    const q = req.query.q?.trim();
    if (!q) {
      return res.json({ success: true, data: [], total: 0 });
    }

    const { page, limit, skip } = paginate(req.query.page, req.query.limit);

    const query = {
      ...getPublishedQuery(),
      $text: { $search: q },
    };

    const [articles, total] = await Promise.all([
      Article.find(query, { score: { $meta: 'textScore' } })
        .populate(populateFields)
        .sort({ score: { $meta: 'textScore' } })
        .skip(skip)
        .limit(limit)
        .lean(),
      Article.countDocuments(query),
    ]);

    res.json({
      success: true,
      data: articles,
      total,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

export const getRelated = async (req, res, next) => {
  try {
    const article = await Article.findOne({ slug: req.params.slug });
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }

    const related = await Article.find({
      ...getPublishedQuery(),
      _id: { $ne: article._id },
      category: article.category,
    })
      .populate(populateFields)
      .sort({ publishedAt: -1 })
      .limit(6)
      .lean();

    res.json({ success: true, data: related });
  } catch (error) {
    next(error);
  }
};

/** Suggest English-only slug from title (translates Tamil → English, never Tanglish). */
export const suggestSlug = async (req, res, next) => {
  try {
    const title = String(req.body?.title || req.query?.title || '').trim();
    if (!title) {
      return res.status(400).json({ success: false, message: 'Title is required' });
    }
    const excludeId = req.body?.excludeId || req.query?.excludeId || null;
    const slug = await generateSlug(title, excludeId);
    res.json({ success: true, data: { slug } });
  } catch (error) {
    next(error);
  }
};

export const createArticle = async (req, res, next) => {
  try {
    const data = applyArticleFlags(
      applyPublishTimestamp({ ...req.body, createdBy: req.user._id }),
      req.body
    );
    data.content = sanitizeContent(data.content);
    data.slug = data.slug || (await generateSlug(data.title));
    if (Object.prototype.hasOwnProperty.call(req.body, 'mustReadArticles')) {
      data.mustReadArticles = sanitizeMustReadArticles(req.body.mustReadArticles);
    }

    if (isAuthorRole(req.user)) {
      data.status = clampAuthorStatus(data.status);
    }

    if (data.status === ARTICLE_STATUS.PUBLISHED && !data.publishedAt) {
      data.publishedAt = new Date();
    }

    const article = await Article.create(data);
    const populated = await Article.findById(article._id).populate(populateFields);
    if (data.status === ARTICLE_STATUS.PUBLISHED) invalidateRssCache();
    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const updateArticle = async (req, res, next) => {
  try {
    let article = await Article.findById(req.params.id);
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }

    if (!(await assertAuthorOwnsArticle(req.user, article))) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    // Authors cannot change published or trashed articles — admin only
    if (
      isAuthorRole(req.user) &&
      [ARTICLE_STATUS.PUBLISHED, ARTICLE_STATUS.TRASH].includes(article.status)
    ) {
      return res.status(403).json({
        success: false,
        message: 'Published and Trash articles can only be edited by admin',
      });
    }

    const data = applyArticleFlags(applyPublishTimestamp({ ...req.body }, article), req.body);
    if (data.content) data.content = sanitizeContent(data.content);
    if (data.title && !data.slug) data.slug = await generateSlug(data.title, req.params.id);
    if (Object.prototype.hasOwnProperty.call(req.body, 'mustReadArticles')) {
      data.mustReadArticles = sanitizeMustReadArticles(req.body.mustReadArticles, req.params.id);
    }

    if (isAuthorRole(req.user) && Object.prototype.hasOwnProperty.call(data, 'status')) {
      data.status = clampAuthorStatus(data.status);
    }

    if (data.status === ARTICLE_STATUS.PUBLISHED && !data.publishedAt && !article.publishedAt) {
      data.publishedAt = new Date();
    }

    // Strip keys that break findByIdAndUpdate / are server-owned
    delete data._id;
    delete data.id;
    delete data.__v;
    delete data.createdAt;
    delete data.updatedAt;
    delete data.createdBy;
    delete data.views;

    article = await Article.findByIdAndUpdate(
      req.params.id,
      { $set: data },
      {
        new: true,
        runValidators: true,
      }
    ).populate(populateFields);

    invalidateRssCache();
    res.json({ success: true, data: article });
  } catch (error) {
    next(error);
  }
};

export const deleteArticle = async (req, res, next) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }

    if (!(await assertAuthorOwnsArticle(req.user, article))) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    const permanent =
      req.query.permanent === 'true' || article.status === ARTICLE_STATUS.TRASH;

    if (permanent) {
      await Article.findByIdAndDelete(req.params.id);
      invalidateRssCache();
      return res.json({ success: true, message: 'Article permanently deleted' });
    }

    await Article.findByIdAndUpdate(req.params.id, {
      status: ARTICLE_STATUS.TRASH,
    });
    invalidateRssCache();
    res.json({ success: true, message: 'Article moved to trash' });
  } catch (error) {
    next(error);
  }
};

export const addLiveUpdate = async (req, res, next) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }

    article.liveUpdates.push(req.body);
    article.isLive = true;
    await article.save();

    res.json({ success: true, data: article.liveUpdates });
  } catch (error) {
    next(error);
  }
};

/** Manual English → Tamil for one article (Edit page “Convert to Tamil”).
 *  Translates: title, excerpt, full Content, AEO/GEO, and SEO text fields.
 */
export const translateArticleToTamil = async (req, res, next) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found' });
    }

    if (!(await assertAuthorOwnsArticle(req.user, article))) {
      return res.status(403).json({ success: false, message: 'Not allowed to edit this article' });
    }

    const titleIn = String(article.title || '').trim();
    const excerptIn = String(article.excerpt || '').trim();
    const contentIn = String(article.content || '').trim();

    let convertedAny = false;

    try {
      // Title + excerpt (if still English)
      if (!hasTamil(titleIn) || (excerptIn && isMostlyEnglish(excerptIn))) {
        const ta = await translateNewsToTamil({
          title: titleIn,
          excerpt: excerptIn,
          content: contentIn || excerptIn,
          priority: true,
        });
        if (ta?.title && hasTamil(ta.title)) {
          article.title = ta.title;
          if (ta.excerpt) article.excerpt = ta.excerpt;
          convertedAny = true;
        } else if (!hasTamil(titleIn)) {
          return res.status(422).json({
            success: false,
            message:
              'Tamil conversion failed on title. Wait a minute and try again, or add Gemini credits in AI Studio.',
          });
        }
      } else if (excerptIn && isMostlyEnglish(excerptIn)) {
        article.excerpt = await translateTextToTamil(excerptIn, { priority: true });
        convertedAny = true;
      }

      // Full Content — always when body still has English (even if title is Tamil)
      if (contentIn && isMostlyEnglish(contentIn)) {
        console.log(`[translate-tamil] Translating Content (${contentIn.length} html chars)`);
        const htmlTa = await translateHtmlToTamil(contentIn, { priority: true });
        // Accept any Tamil body that differs from English input (names/URLs may keep Latin)
        if (htmlTa && hasTamil(htmlTa) && String(htmlTa).trim() !== contentIn) {
          article.content = sanitizeContent(htmlTa);
          convertedAny = true;
        } else {
          const taBody = await translateNewsToTamil({
            title: article.title || titleIn,
            excerpt: article.excerpt || excerptIn,
            content: contentIn,
            priority: true,
          });
          if (taBody?.contentHtml && hasTamil(taBody.contentHtml)) {
            article.content = sanitizeContent(taBody.contentHtml);
            convertedAny = true;
          } else {
            return res.status(422).json({
              success: false,
              message:
                'Content could not be converted to Tamil. Wait a minute and try Convert to Tamil again.',
            });
          }
        }
      }

      // AEO / GEO — backfill Entities + Question headings if RSS left them empty
      if (!Array.isArray(article.entities) || article.entities.length === 0
        || !Array.isArray(article.aeoHeadings) || article.aeoHeadings.length === 0) {
        const seeded = buildRssAeoFields({
          title: article.title || titleIn,
          excerpt: article.excerpt || excerptIn,
          content: article.content || contentIn,
          tags: article.tags || [],
        });
        if (!article.entities?.length && seeded.entities.length) {
          article.entities = seeded.entities;
          convertedAny = true;
        }
        if (!article.aeoHeadings?.length && seeded.aeoHeadings.length) {
          article.aeoHeadings = seeded.aeoHeadings;
          convertedAny = true;
        }
      }

      const aeoPairs = [
        ['directAnswer', article.directAnswer],
        ['aiSummary', article.aiSummary],
      ];
      for (const [key, val] of aeoPairs) {
        const s = String(val || '').trim();
        if (!s || hasTamil(s)) continue;
        article[key] = await translateTextToTamil(s, { priority: true });
        convertedAny = true;
      }

      if (Array.isArray(article.entities) && article.entities.length) {
        const next = [];
        for (const ent of article.entities) {
          const s = String(ent || '').trim();
          if (!s) continue;
          next.push(hasTamil(s) ? s : await translateTextToTamil(s, { priority: true }));
        }
        if (next.some((v, i) => v !== String(article.entities[i] || '').trim())) {
          article.entities = next;
          convertedAny = true;
        }
      }

      if (Array.isArray(article.aeoHeadings) && article.aeoHeadings.length) {
        const next = [];
        for (const h of article.aeoHeadings) {
          const s = String(h || '').trim();
          if (!s) continue;
          next.push(hasTamil(s) ? s : await translateTextToTamil(s, { priority: true }));
        }
        article.aeoHeadings = next;
        convertedAny = true;
      }

      if (Array.isArray(article.faqs) && article.faqs.length) {
        for (const faq of article.faqs) {
          if (faq.question && !hasTamil(faq.question)) {
            faq.question = await translateTextToTamil(faq.question, { priority: true });
            convertedAny = true;
          }
          if (faq.answer && !hasTamil(faq.answer)) {
            faq.answer = await translateTextToTamil(faq.answer, { priority: true });
            convertedAny = true;
          }
        }
      }

      // SEO (+ social meta)
      const seoKeys = [
        'seoTitle',
        'metaDescription',
        'focusKeyword',
        'ogTitle',
        'ogDescription',
        'twitterTitle',
        'twitterDescription',
        'imageAlt',
        'imageCaption',
      ];
      for (const key of seoKeys) {
        const s = String(article[key] || '').trim();
        if (!s || hasTamil(s)) continue;
        article[key] = await translateTextToTamil(s, { priority: true });
        convertedAny = true;
      }

      if (Array.isArray(article.secondaryKeywords) && article.secondaryKeywords.length) {
        const next = [];
        for (const kw of article.secondaryKeywords) {
          const s = String(kw || '').trim();
          if (!s) continue;
          next.push(hasTamil(s) ? s : await translateTextToTamil(s, { priority: true }));
        }
        article.secondaryKeywords = next;
        convertedAny = true;
      }
    } catch (err) {
      console.warn('[translate-tamil]', err.message);
      return res.status(502).json({
        success: false,
        message: `Tamil conversion error: ${err.message || 'translator unavailable'}`,
      });
    }

    if (
      !convertedAny &&
      hasTamil(article.title) &&
      !isMostlyEnglish(article.content || article.excerpt || '')
    ) {
      const populated = await Article.findById(article._id)
        .populate('category author district')
        .lean();
      return res.json({
        success: true,
        message: 'Article is already in Tamil',
        data: populated,
        alreadyTamil: true,
      });
    }

    if (!hasTamil(article.title) && !hasTamil(article.content || '')) {
      return res.status(422).json({
        success: false,
        message:
          'Tamil conversion failed. Wait a minute and try again, or add Gemini credits in AI Studio.',
      });
    }

    // Keep good English slug — never rebuild from Tamil (avoids Tanglish).
    // Only regenerate if missing, non-ASCII, or Tanglish.
    const currentSlug = String(article.slug || '');
    const needsEnglishSlug =
      !currentSlug ||
      /[^\x00-\x7f]/.test(currentSlug) ||
      isTanglishSlug(currentSlug) ||
      !/[a-z]/i.test(currentSlug);

    if (needsEnglishSlug) {
      try {
        const slugSource =
          (article.seoTitle && !hasTamil(article.seoTitle) && article.seoTitle) ||
          (article.focusKeyword && !hasTamil(article.focusKeyword) && article.focusKeyword) ||
          article.title;
        article.slug = await generateSlug(slugSource, article._id);
      } catch {
        /* keep existing slug */
      }
    }

    const tags = Array.isArray(article.tags) ? [...article.tags] : [];
    for (const t of ['தமிழ்', 'tamil']) {
      if (!tags.some((x) => String(x).toLowerCase() === t.toLowerCase())) tags.push(t);
    }
    article.tags = tags.slice(0, 20);

    // Auto canonical (public site URL) + keywords from title
    const rawSite = String(process.env.PUBLIC_SITE_URL || process.env.CLIENT_URL || '')
      .split(',')[0]
      .trim()
      .replace(/\/$/, '');
    const publicOrigin =
      rawSite && !/localhost|127\.0\.0\.1/i.test(rawSite)
        ? rawSite
        : 'https://www.thegreatindianews.com';

    let catSlug = '';
    try {
      await article.populate('category');
      catSlug = article.category?.slug || '';
    } catch {
      /* ignore */
    }
    const path = catSlug && article.slug
      ? `/${catSlug}/${article.slug}`
      : article.slug
        ? `/news/${article.slug}`
        : '/';
    article.canonicalUrl = `${publicOrigin}${path}`;

    const titleWords = String(article.title || '')
      .split(/[\s,|/–—:·.•\-_/\\()[\]{}]+/u)
      .map((w) => w.trim())
      .filter((w) => w.length > 1);
    if (!article.focusKeyword) {
      article.focusKeyword = titleWords.slice(0, 3).join(' ') || 'தமிழ் செய்தி';
    }
    const catName = article.category?.nameTamil || article.category?.name || '';
    const kw = [
      ...new Set(
        [
          catName,
          'தமிழ் செய்தி',
          'Tamil news',
          'The Great India News',
          'Tamil Nadu',
          ...tags.slice(0, 6),
          ...titleWords.slice(0, 8),
        ].filter(Boolean)
      ),
    ].slice(0, 12);
    article.secondaryKeywords = kw;
    if (!article.seoTitle) article.seoTitle = String(article.title || '').slice(0, 110);
    if (!article.metaDescription) {
      article.metaDescription = String(article.excerpt || article.title || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
    }
    if (!article.ogTitle) article.ogTitle = article.seoTitle;
    if (!article.ogDescription) article.ogDescription = article.metaDescription;

    await article.save();
    invalidateRssCache();

    const populated = await Article.findById(article._id)
      .populate('category author district')
      .lean();

    res.json({
      success: true,
      message: 'Converted to Tamil (content, AEO/GEO, SEO URL + keywords)',
      data: populated,
    });
  } catch (error) {
    next(error);
  }
};

export const getDashboardStats = async (req, res, next) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      todayCount,
      published,
      drafts,
      pending,
      scheduled,
      totalViews,
      breakingCount,
      authorCount,
      userCount,
      adCount,
    ] = await Promise.all([
      Article.countDocuments({ createdAt: { $gte: today } }),
      Article.countDocuments({ status: ARTICLE_STATUS.PUBLISHED }),
      Article.countDocuments({ status: ARTICLE_STATUS.DRAFT }),
      Article.countDocuments({ status: ARTICLE_STATUS.PENDING }),
      Article.countDocuments({ status: ARTICLE_STATUS.SCHEDULED }),
      Article.aggregate([{ $group: { _id: null, total: { $sum: '$views' } } }]),
      (await import('../models/BreakingNews.js')).default.countDocuments({ isActive: true }),
      (await import('../models/Author.js')).default.countDocuments({ status: 'active' }),
      (await import('../models/User.js')).default.countDocuments(),
      (await import('../models/Advertisement.js')).default.countDocuments({ isActive: true }),
    ]);

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const dailyViews = await Article.aggregate([
      { $match: { publishedAt: { $gte: thirtyDaysAgo }, status: ARTICLE_STATUS.PUBLISHED } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$publishedAt' } },
          views: { $sum: '$views' },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const topArticles = await Article.find({ status: ARTICLE_STATUS.PUBLISHED })
      .sort({ views: -1 })
      .limit(5)
      .select('title slug views')
      .lean();

    const categoryStats = await Article.aggregate([
      { $match: { status: ARTICLE_STATUS.PUBLISHED } },
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 },
    ]);

    res.json({
      success: true,
      data: {
        todayCount,
        published,
        drafts,
        pending,
        scheduled,
        totalViews: totalViews[0]?.total || 0,
        breakingCount,
        authorCount,
        userCount,
        adCount,
        dailyViews,
        topArticles,
        categoryStats,
      },
    });
  } catch (error) {
    next(error);
  }
};

