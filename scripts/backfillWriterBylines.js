import 'dotenv/config';
import mongoose from 'mongoose';
import Author from '../models/Author.js';
import { ensureWriterBylines } from '../utils/authorUserSync.js';

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const result = await ensureWriterBylines();
const authors = await Author.find({ status: 'active' })
  .populate('user', 'name email role')
  .sort({ name: 1 })
  .lean();

console.log(
  JSON.stringify(
    {
      ensure: result,
      activeAuthors: authors.map((a) => ({
        name: a.name,
        role: a.user?.role || null,
        email: a.user?.email || null,
      })),
      count: authors.length,
    },
    null,
    2
  )
);

await mongoose.disconnect();
