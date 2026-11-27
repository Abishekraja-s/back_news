import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Author from '../models/Author.js';

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const users = await User.find()
  .select('name email role status createdAt')
  .sort({ createdAt: -1 })
  .lean();

const authors = await Author.find().select('name user status').lean();
const byUser = new Map(authors.filter((a) => a.user).map((a) => [String(a.user), a]));

console.log(
  JSON.stringify(
    {
      totalUsers: users.length,
      byRole: users.reduce((acc, u) => {
        acc[u.role] = (acc[u.role] || 0) + 1;
        return acc;
      }, {}),
      users: users.map((u) => ({
        name: u.name,
        email: u.email,
        role: u.role,
        status: u.status,
        hasAuthor: Boolean(byUser.get(String(u._id))),
        authorName: byUser.get(String(u._id))?.name || null,
      })),
    },
    null,
    2
  )
);

await mongoose.disconnect();
