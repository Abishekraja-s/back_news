import slugify from 'slugify';
import Author from '../models/Author.js';
import User from '../models/User.js';
import { ROLES } from '../config/constants.js';

/** Login roles that also appear in the article Author dropdown */
export const BYLINE_ROLES = [ROLES.AUTHOR, ROLES.REPORTER, ROLES.EDITOR];

const makeAuthorSlug = async (name, excludeId = null) => {
  let baseSlug = slugify(String(name || '').trim(), { lower: true, strict: true, locale: 'ta' });
  if (!baseSlug) {
    baseSlug = slugify(String(name || ''), { lower: true, strict: false }) || `author-${Date.now()}`;
  }
  let slug = baseSlug;
  let counter = 1;
  while (true) {
    const query = { slug };
    if (excludeId) query._id = { $ne: excludeId };
    const existing = await Author.findOne(query).select('_id').lean();
    if (!existing) break;
    slug = `${baseSlug}-${counter}`;
    counter += 1;
  }
  return slug;
};

/**
 * Keep Author byline in sync with a writer User (AUTHOR / REPORTER / EDITOR).
 * - Creates Author if missing
 * - Links existing Author by user id, then by matching name/slug
 * - Unlinks when role is no longer a byline role
 */
export const syncAuthorProfileForUser = async (userDoc) => {
  if (!userDoc?._id) return null;
  const userId = userDoc._id;
  const role = userDoc.role;
  const userActive = userDoc.status === 'active';

  // Non-writer roles, or inactive/suspended users → hide from article Author dropdown
  if (!BYLINE_ROLES.includes(role) || !userActive) {
    if (!BYLINE_ROLES.includes(role)) {
      await Author.updateMany({ user: userId }, { $unset: { user: 1 }, $set: { status: 'inactive' } });
    } else {
      await Author.updateMany({ user: userId }, { $set: { status: 'inactive' } });
    }
    return null;
  }

  const name = String(userDoc.name || '').trim() || 'Author';
  let author = await Author.findOne({ user: userId });

  if (!author) {
    const slugGuess = slugify(name, { lower: true, strict: true, locale: 'ta' })
      || slugify(name, { lower: true, strict: false });
    author = await Author.findOne({
      $or: [{ name }, ...(slugGuess ? [{ slug: slugGuess }] : [])],
    });
  }

  if (author) {
    // One user → one author
    await Author.updateMany(
      { user: userId, _id: { $ne: author._id } },
      { $unset: { user: 1 } }
    );
    author.user = userId;
    // Keep existing Tamil/custom byline name; only fill if empty
    if (!String(author.name || '').trim() && name) author.name = name;
    author.status = 'active';
    await author.save();
    return author;
  }

  const slug = await makeAuthorSlug(name);
  author = await Author.create({
    name,
    slug,
    user: userId,
    designation: role === ROLES.EDITOR ? 'Editor' : 'Reporter',
    status: 'active',
  });
  return author;
};

/** Create missing bylines for all active writer users (AUTHOR / REPORTER / EDITOR). */
export const ensureWriterBylines = async () => {
  const writers = await User.find({
    role: { $in: BYLINE_ROLES },
    status: 'active',
  }).select('name email role status');

  if (!writers.length) return { checked: 0, created: 0 };

  const linked = await Author.find({
    user: { $in: writers.map((w) => w._id) },
  })
    .select('user')
    .lean();
  const linkedSet = new Set(linked.map((a) => String(a.user)));

  let created = 0;
  for (const user of writers) {
    if (linkedSet.has(String(user._id))) continue;
    const author = await syncAuthorProfileForUser(user);
    if (author) created += 1;
  }
  return { checked: writers.length, created };
};
