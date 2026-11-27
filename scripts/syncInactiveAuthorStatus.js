import 'dotenv/config';
import mongoose from 'mongoose';
import Author from '../models/Author.js';
import User from '../models/User.js';
import { BYLINE_ROLES, syncAuthorProfileForUser, ensureWriterBylines } from '../utils/authorUserSync.js';

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

await ensureWriterBylines();

const writers = await User.find({ role: { $in: BYLINE_ROLES } }).select(
  'name email role status'
);
for (const user of writers) {
  await syncAuthorProfileForUser(user);
}

const authors = await Author.find({ status: 'active', user: { $ne: null } })
  .populate({ path: 'user', select: 'name email role status', match: { status: 'active' } })
  .sort({ name: 1 })
  .lean();

const visible = authors.filter((a) => a.user?.status === 'active');

console.log(
  JSON.stringify(
    {
      writerUsers: writers.map((u) => ({ name: u.name, status: u.status, role: u.role })),
      dropdownNames: visible.map((a) => a.name),
      dropdownCount: visible.length,
    },
    null,
    2
  )
);

await mongoose.disconnect();
