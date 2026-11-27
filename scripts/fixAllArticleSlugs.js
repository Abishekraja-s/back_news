/**
 * Rebuild RSS / weak / garbage slugs from titles (Tamil-safe).
 * Usage: node scripts/fixAllArticleSlugs.js
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import Article from '../models/Article.js';
import { titleToSlugBase } from '../utils/helpers.js';

const needsRebuild = (slug = '') =>
  !slug ||
  slug.length < 3 ||
  /^rss-[a-z0-9]+$/i.test(slug) ||
  /^article-[a-z0-9]+$/i.test(slug) ||
  /^news-[a-z0-9]+$/i.test(slug) ||
  /^[\s.\-_:!|]+$/u.test(slug);

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const all = await Article.find({}).select('_id title slug importSource').lean();
const used = new Set(all.map((a) => a.slug).filter(Boolean));

const targets = all.filter(
  (a) => a.importSource === 'rss' || needsRebuild(a.slug)
);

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

let updated = 0;
const samples = [];
const ops = [];

for (const row of targets) {
  const next = allocate(row.title, row.slug);
  if (next === row.slug) continue;
  ops.push({
    updateOne: {
      filter: { _id: row._id },
      update: { $set: { slug: next } },
    },
  });
  updated += 1;
  if (samples.length < 12) {
    samples.push({
      old: row.slug,
      new: next,
      title: String(row.title || '').slice(0, 70),
    });
  }
}

const BATCH = 500;
for (let i = 0; i < ops.length; i += BATCH) {
  await Article.bulkWrite(ops.slice(i, i + BATCH), { ordered: false });
  console.log(`… wrote ${Math.min(i + BATCH, ops.length)} / ${ops.length}`);
}

console.log(JSON.stringify({ targets: targets.length, updated, samples }, null, 2));
await mongoose.disconnect();
