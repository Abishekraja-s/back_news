import 'dotenv/config';
import mongoose from 'mongoose';
import Author from '../models/Author.js';
import User from '../models/User.js';
import { ROLES } from '../config/constants.js';

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const authorUsers = await User.find({ role: ROLES.AUTHOR })
  .select('name email role status createdAt')
  .sort({ createdAt: -1 })
  .lean();

const authors = await Author.find()
  .populate('user', 'name email role status')
  .select('name slug status user createdAt')
  .sort({ createdAt: -1 })
  .lean();

const linkedUserIds = new Set(
  authors.map((a) => (a.user?._id || a.user ? String(a.user._id || a.user) : '')).filter(Boolean)
);

const usersWithoutAuthor = authorUsers.filter((u) => !linkedUserIds.has(String(u._id)));
const authorsWithoutUser = authors.filter((a) => !a.user);

console.log(
  JSON.stringify(
    {
      authorUserCount: authorUsers.length,
      authorDocCount: authors.length,
      usersWithoutAuthor: usersWithoutAuthor.map((u) => ({
        id: String(u._id),
        name: u.name,
        email: u.email,
        status: u.status,
      })),
      authors: authors.map((a) => ({
        name: a.name,
        status: a.status,
        user: a.user ? `${a.user.name} <${a.user.email}>` : null,
      })),
      authorsWithoutUser: authorsWithoutUser.map((a) => a.name),
    },
    null,
    2
  )
);

await mongoose.disconnect();
