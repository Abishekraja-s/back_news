/**
 * Rebuild all non-English / weak slugs to English-only transliterated slugs.
 * Usage: node scripts/fixAllArticleSlugs.js
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import Article from '../models/Article.js';
import { titleToSlugBase } from '../utils/helpers.js';

const needsRebuild = (slug = '') =>
  !slug ||
  slug.length < 2 ||
  /[^\x00-\x7f]/.test(slug) || // Tamil / any non-ASCII
  !/[a-z]/i.test(slug) ||
  /^rss-[a-z0-9]+$/i.test(slug) ||
  /^article-[a-z0-9]+$/i.test(slug) ||
  /^news-[a-z0-9]+$/i.test(slug);

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const all = await Article.find({}).select('_id title slug').lean();
const used = new Set(all.map((a) => a.slug).filter(Boolean));
const targets = all.filter((a) => needsRebuild(a.slug));

console.log(`Total=${all.length} · rebuild targets=${targets.length}`);

const allocate = (title, currentSlug) => {
  const base = titleToSlugBase(title, 'article');
  if (currentSlug) used.delete(currentSlug);
  let slug = base;
  let n = 1;
  while (used.has(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  used.add(slug);
  return slug;
};

const ops = [];
const samples = [];
for (const row of targets) {
  const next = allocate(row.title, row.slug);
  if (next === row.slug) continue;
  ops.push({
    updateOne: {
      filter: { _id: row._id },
      update: { $set: { slug: next } },
    },
  });
  if (samples.length < 12) {
    samples.push({
      old: String(row.slug || '').slice(0, 60),
      new: next,
      title: String(row.title || '').slice(0, 60),
    });
  }
}

const BATCH = 500;
for (let i = 0; i < ops.length; i += BATCH) {
  await Article.bulkWrite(ops.slice(i, i + BATCH), { ordered: false });
  console.log(`… wrote ${Math.min(i + BATCH, ops.length)} / ${ops.length}`);
}

console.log(JSON.stringify({ targets: targets.length, updated: ops.length, samples }, null, 2));
await mongoose.disconnect();
