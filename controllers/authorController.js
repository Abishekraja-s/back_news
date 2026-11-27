import Author from '../models/Author.js';
import Article from '../models/Article.js';
import User from '../models/User.js';
import { paginate } from '../utils/helpers.js';
import { ARTICLE_STATUS, ROLES } from '../config/constants.js';
import { ensureWriterBylines } from '../utils/authorUserSync.js';

const normalizeAuthorUserId = (value) => {
  if (value == null || value === '') return null;
  const id = String(value?._id || value).trim();
  return id || null;
};

/** Ensure one login user links to at most one Author profile. */
const assignAuthorUserExclusive = async (userId, authorId = null) => {
  if (!userId) return;
  const filter = { user: userId };
  if (authorId) filter._id = { $ne: authorId };
  await Author.updateMany(filter, { $unset: { user: 1 } });
};

export const getAuthors = async (req, res, next) => {
  try {
    // Users (AUTHOR / REPORTER / EDITOR) without a byline → create so dropdown stays complete
    await ensureWriterBylines();

    // Article Author dropdown: only bylines linked to an active User
    const authors = await Author.find({ status: 'active', user: { $ne: null } })
      .populate({
        path: 'user',
        select: 'name email role status',
        match: { status: 'active' },
      })
      .select('name slug designation avatar bio status user')
      .sort({ name: 1 })
      .lean();

    const data = authors
      .filter((a) => a.user && a.user.status === 'active')
      .map((a) => ({
        ...a,
        // Prefer live user display name when present
        name: a.name || a.user.name,
      }));

    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const getAllAuthors = async (req, res, next) => {
  try {
    const authors = await Author.find()
      .populate('user', 'name email role status')
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, data: authors });
  } catch (error) {
    next(error);
  }
};

/** Login users (role AUTHOR) that can be linked to an Author byline. */
export const getLinkableUsers = async (req, res, next) => {
  try {
    const users = await User.find({
      role: ROLES.AUTHOR,
      status: 'active',
    })
      .select('name email role status')
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, data: users });
  } catch (error) {
    next(error);
  }
};

export const getAuthorBySlug = async (req, res, next) => {
  try {
    const author = await Author.findOne({ slug: req.params.slug, status: 'active' });
    if (!author) {
      return res.status(404).json({ success: false, message: 'Author not found' });
    }

    const { page, limit, skip } = paginate(req.query.page, req.query.limit);
    const query = {
      author: author._id,
      status: ARTICLE_STATUS.PUBLISHED,
      publishedAt: { $lte: new Date() },
    };

    const [articles, total] = await Promise.all([
      Article.find(query)
        .populate('category', 'name nameTamil slug')
        .sort({ publishedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Article.countDocuments(query),
    ]);

    res.json({
      success: true,
      data: { author, articles },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

export const createAuthor = async (req, res, next) => {
  try {
    const payload = { ...req.body };
    payload.user = normalizeAuthorUserId(payload.user);
    if (payload.user) {
      const loginUser = await User.findOne({ _id: payload.user, role: ROLES.AUTHOR });
      if (!loginUser) {
        return res.status(400).json({
          success: false,
          message: 'Linked login must be an active user with role AUTHOR',
        });
      }
      await assignAuthorUserExclusive(payload.user);
    }

    const author = await Author.create(payload);
    const populated = await Author.findById(author._id)
      .populate('user', 'name email role status')
      .lean();
    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const updateAuthor = async (req, res, next) => {
  try {
    const payload = { ...req.body };
    if (Object.prototype.hasOwnProperty.call(payload, 'user')) {
      payload.user = normalizeAuthorUserId(payload.user);
      if (payload.user) {
        const loginUser = await User.findOne({ _id: payload.user, role: ROLES.AUTHOR });
        if (!loginUser) {
          return res.status(400).json({
            success: false,
            message: 'Linked login must be an active user with role AUTHOR',
          });
        }
        await assignAuthorUserExclusive(payload.user, req.params.id);
      } else {
        payload.user = null;
      }
    }

    const author = await Author.findByIdAndUpdate(req.params.id, payload, {
      new: true,
      runValidators: true,
    }).populate('user', 'name email role status');

    if (!author) {
      return res.status(404).json({ success: false, message: 'Author not found' });
    }
    res.json({ success: true, data: author });
  } catch (error) {
    next(error);
  }
};

export const deleteAuthor = async (req, res, next) => {
  try {
    await Author.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: 'Author deleted' });
  } catch (error) {
    next(error);
  }
};
