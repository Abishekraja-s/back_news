import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Author from '../models/Author.js';
import { syncAuthorProfileForUser } from '../utils/authorUserSync.js';

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const user = await User.findOne({ email: 'author@thegreatindianews.com' });
console.log('before', { id: user?._id, name: user?.name, role: user?.role });

try {
  const author = await syncAuthorProfileForUser(user);
  console.log('synced', author ? { id: author._id, name: author.name, slug: author.slug } : null);
} catch (err) {
  console.error('sync error', err.message, err);
}

const all = await Author.find().select('name slug status user').lean();
console.log('authors now', all.length, all.map((a) => a.name));

await mongoose.disconnect();
