import RssFeedSource from '../models/RssFeedSource.js';
import Article from '../models/Article.js';
import { ARTICLE_STATUS } from '../config/constants.js';
import { ingestFeedSource, runAllRssIngest } from '../services/rssIngestService.js';
import { invalidateRssCache } from '../services/rssFeedService.js';
import { paginate, generateSlug } from '../utils/helpers.js';

const populateSource = [
  { path: 'category', select: 'name nameTamil slug' },
  { path: 'author', select: 'name slug' },
];

/** Parse YYYY-MM-DD as local calendar day (avoids UTC offset misses). */
const parseLocalDay = (ymd, endOfDay = false) => {
  const m = String(ymd || '')
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  if ([y, mo, d].some((n) => Number.isNaN(n))) return null;
  const dt = endOfDay
    ? new Date(y, mo, d, 23, 59, 59, 999)
    : new Date(y, mo, d, 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

const buildImportDateFilter = (from, to) => {
  const createdAt = {};
  if (from) {
    const start = parseLocalDay(from, false);
    if (start) createdAt.$gte = start;
  }
  if (to) {
    const end = parseLocalDay(to, true);
    if (end) createdAt.$lte = end;
  }
  return Object.keys(createdAt).length ? { createdAt } : null;
};

export const listSources = async (req, res, next) => {
  try {
    const sources = await RssFeedSource.find()
      .populate(populateSource)
      .sort({ updatedAt: -1 });
    res.json({ success: true, data: sources });
  } catch (error) {
    next(error);
  }
};

export const createSource = async (req, res, next) => {
  try {
    const {
      name,
      feedUrl,
      category,
      author,
      tags,
      enabled,
      autoFetchEnabled,
      fetchIntervalMinutes,
      createAsStatus,
      maxItemsPerFetch,
      fetchFullContent,
      translateToTamil,
    } = req.body;

    if (!name?.trim() || !feedUrl?.trim() || !category || !author) {
      return res.status(400).json({
        success: false,
        message: 'Name, feed URL, category and author are required',
      });
    }

    const source = await RssFeedSource.create({
      name: name.trim(),
      feedUrl: feedUrl.trim(),
      category,
      author,
      tags: Array.isArray(tags)
        ? tags
        : String(tags || '')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
      enabled: enabled !== false,
      autoFetchEnabled: Boolean(autoFetchEnabled),
      fetchIntervalMinutes: Number(fetchIntervalMinutes) || 60,
      createAsStatus: createAsStatus || ARTICLE_STATUS.DRAFT,
      maxItemsPerFetch: Number(maxItemsPerFetch) || 20,
      fetchFullContent: fetchFullContent !== false,
      translateToTamil: false,
      createdBy: req.user._id,
    });

    const populated = await RssFeedSource.findById(source._id).populate(populateSource);
    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ success: false, message: 'This feed URL already exists' });
    }
    next(error);
  }
};

export const updateSource = async (req, res, next) => {
  try {
    const source = await RssFeedSource.findById(req.params.id);
    if (!source) {
      return res.status(404).json({ success: false, message: 'RSS source not found' });
    }

    const fields = [
      'name',
      'feedUrl',
      'category',
      'author',
      'enabled',
      'autoFetchEnabled',
      'fetchIntervalMinutes',
      'createAsStatus',
      'maxItemsPerFetch',
      'fetchFullContent',
      'translateToTamil',
    ];
    fields.forEach((key) => {
      if (req.body[key] !== undefined) source[key] = req.body[key];
    });
    // Auto English→Tamil on fetch disabled — use Edit Article → Convert to Tamil
    source.translateToTamil = false;
    if (req.body.tags !== undefined) {
      source.tags = Array.isArray(req.body.tags)
        ? req.body.tags
        : String(req.body.tags || '')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean);
    }

    await source.save();
    const populated = await RssFeedSource.findById(source._id).populate(populateSource);
    res.json({ success: true, data: populated });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ success: false, message: 'This feed URL already exists' });
    }
    next(error);
  }
};

export const deleteSource = async (req, res, next) => {
  try {
    const source = await RssFeedSource.findByIdAndDelete(req.params.id);
    if (!source) {
      return res.status(404).json({ success: false, message: 'RSS source not found' });
    }
    res.json({ success: true, message: 'RSS source deleted' });
  } catch (error) {
    next(error);
  }
};

export const fetchNow = async (req, res, next) => {
  try {
    const { sourceId } = req.body || {};
    if (sourceId) {
      const source = await RssFeedSource.findById(sourceId);
      if (!source) {
        return res.status(404).json({ success: false, message: 'RSS source not found' });
      }
      if (!source.enabled) {
        return res.status(400).json({ success: false, message: 'Source is disabled' });
      }
      const result = await ingestFeedSource(source, { userId: req.user._id });
      return res.json({
        success: result.success,
        message: result.message || result.error,
        data: result,
      });
    }

    const result = await runAllRssIngest({ userId: req.user._id, onlyAuto: false });
    res.json({
      success: true,
      message: `Fetched ${result.fetched} items · created ${result.created} · skipped ${result.skipped}`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const listRssArticles = async (req, res, next) => {
  try {
    const { page = 1, limit = 20, status, q, feedId, from, to } = req.query;
    const filter = { importSource: 'rss' };
    if (status) filter.status = status;
    if (feedId) filter.rssFeed = feedId;
    if (q?.trim()) {
      filter.$or = [
        { title: new RegExp(q.trim(), 'i') },
        { excerpt: new RegExp(q.trim(), 'i') },
      ];
    }
    const dateFilter = buildImportDateFilter(from, to);
    if (dateFilter) Object.assign(filter, dateFilter);

    const { page: pageNum, limit: limitNum, skip } = paginate(page, limit);
    const [items, total, newest] = await Promise.all([
      Article.find(filter)
        .populate('category', 'name nameTamil slug')
        .populate('author', 'name slug')
        .populate('rssFeed', 'name feedUrl')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum),
      Article.countDocuments(filter),
      Article.findOne({ importSource: 'rss' })
        .sort({ createdAt: -1 })
        .select('createdAt')
        .lean(),
    ]);

    res.json({
      success: true,
      data: items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.max(Math.ceil(total / limitNum), 1),
      },
      meta: {
        newestImportedAt: newest?.createdAt || null,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const publishRssArticle = async (req, res, next) => {
  try {
    const article = await Article.findOne({ _id: req.params.id, importSource: 'rss' });
    if (!article) {
      return res.status(404).json({ success: false, message: 'RSS article not found' });
    }
    // Keep slug in sync with current title before going live
    article.slug = await generateSlug(article.title, article._id);
    article.status = ARTICLE_STATUS.PUBLISHED;
    if (!article.publishedAt) article.publishedAt = new Date();
    await article.save();
    invalidateRssCache();
    res.json({ success: true, data: article, message: 'Published' });
  } catch (error) {
    next(error);
  }
};

export const bulkPublishRssArticles = async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) {
      return res.status(400).json({ success: false, message: 'No article ids provided' });
    }
    const articles = await Article.find({ _id: { $in: ids }, importSource: 'rss' });
    let modified = 0;
    for (const article of articles) {
      article.slug = await generateSlug(article.title, article._id);
      article.status = ARTICLE_STATUS.PUBLISHED;
      if (!article.publishedAt) article.publishedAt = new Date();
      await article.save();
      modified += 1;
    }
    invalidateRssCache();
    res.json({
      success: true,
      message: `Published ${modified} articles`,
      data: { modified },
    });
  } catch (error) {
    next(error);
  }
};

/** Refresh URL slugs from current titles for selected RSS imports */
export const refreshRssArticleSlugs = async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
    if (!ids.length) {
      return res.status(400).json({ success: false, message: 'No article ids provided' });
    }
    const articles = await Article.find({ _id: { $in: ids }, importSource: 'rss' });
    let updated = 0;
    for (const article of articles) {
      const nextSlug = await generateSlug(article.title, article._id);
      if (article.slug !== nextSlug) {
        article.slug = nextSlug;
        await article.save();
        updated += 1;
      }
    }
    if (updated) invalidateRssCache();
    res.json({
      success: true,
      message: `Updated ${updated} slug(s) from titles`,
      data: { updated, checked: articles.length },
    });
  } catch (error) {
    next(error);
  }
};

export const bulkDeleteRssArticles = async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
    if (!ids.length) {
      return res.status(400).json({ success: false, message: 'No article ids provided' });
    }

    const toDelete = await Article.find({ _id: { $in: ids }, importSource: 'rss' })
      .select('status')
      .lean();
    if (!toDelete.length) {
      return res.status(404).json({ success: false, message: 'No matching RSS articles found' });
    }

    const hadPublished = toDelete.some((a) => a.status === ARTICLE_STATUS.PUBLISHED);
    const result = await Article.deleteMany({
      _id: { $in: toDelete.map((a) => a._id) },
      importSource: 'rss',
    });

    if (hadPublished) invalidateRssCache();
    res.json({
      success: true,
      message: `Deleted ${result.deletedCount} articles`,
      data: { deleted: result.deletedCount },
    });
  } catch (error) {
    next(error);
  }
};

/** Large RSS imports (thousands) — delete in id batches so proxies don't time out. */
const deleteRssArticlesBatched = async (filter) => {
  const BATCH = 800;
  let deleted = 0;
  for (;;) {
    const batch = await Article.find(filter).select('_id').limit(BATCH).lean();
    if (!batch.length) break;
    const result = await Article.deleteMany({
      _id: { $in: batch.map((doc) => doc._id) },
      importSource: 'rss',
    });
    deleted += result.deletedCount || 0;
    if (batch.length < BATCH) break;
  }
  return deleted;
};

export const deleteRssArticlesByDate = async (req, res, next) => {
  try {
    const { from, to, status, dryRun, all } = req.body || {};
    const deleteAll = Boolean(all);

    if (!deleteAll && !from && !to) {
      return res.status(400).json({
        success: false,
        message: 'Provide from and/or to date (YYYY-MM-DD), or set all: true',
      });
    }

    const filter = { importSource: 'rss' };
    if (!deleteAll) {
      const dateFilter = buildImportDateFilter(from, to);
      if (!dateFilter) {
        return res.status(400).json({ success: false, message: 'Invalid date range' });
      }
      Object.assign(filter, dateFilter);
    }
    if (status && Object.values(ARTICLE_STATUS).includes(String(status).toUpperCase())) {
      filter.status = String(status).toUpperCase();
    }

    const [count, newest] = await Promise.all([
      Article.countDocuments(filter),
      Article.findOne({ importSource: 'rss' })
        .sort({ createdAt: -1 })
        .select('createdAt')
        .lean(),
    ]);

    if (dryRun) {
      return res.json({
        success: true,
        data: {
          count,
          newestImportedAt: newest?.createdAt || null,
          filter: {
            from: deleteAll ? null : from || null,
            to: deleteAll ? null : to || null,
            status: filter.status || null,
            all: deleteAll,
          },
        },
        message: `${count} articles match`,
      });
    }

    if (!count) {
      const newestDay = newest?.createdAt
        ? new Date(newest.createdAt).toISOString().slice(0, 10)
        : null;
      return res.json({
        success: true,
        message: newestDay
          ? `No articles matched that filter. Newest import is ${newestDay} — widen “to” through today.`
          : 'No articles matched that filter',
        data: { deleted: 0, newestImportedAt: newest?.createdAt || null },
      });
    }

    const hadPublished =
      filter.status === ARTICLE_STATUS.PUBLISHED ||
      (!filter.status &&
        Boolean(
          await Article.exists({
            ...filter,
            status: ARTICLE_STATUS.PUBLISHED,
          })
        ));

    const deletedCount = await deleteRssArticlesBatched(filter);
    if (hadPublished) invalidateRssCache();

    res.json({
      success: true,
      message: `Deleted ${deletedCount} articles`,
      data: { deleted: deletedCount },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteRssArticle = async (req, res, next) => {
  try {
    const article = await Article.findOneAndDelete({
      _id: req.params.id,
      importSource: 'rss',
    });
    if (!article) {
      return res.status(404).json({ success: false, message: 'RSS article not found' });
    }
    if (article.status === ARTICLE_STATUS.PUBLISHED) invalidateRssCache();
    res.json({ success: true, message: 'Deleted' });
  } catch (error) {
    next(error);
  }
};
