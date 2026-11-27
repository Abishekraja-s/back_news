import 'dotenv/config';
import mongoose from 'mongoose';
import Author from '../models/Author.js';
import User from '../models/User.js';
import { ROLES } from '../config/constants.js';

const NAMES = ['அர்ஜுன் மேனன்', 'கார்த்திக் செல்வம்', 'பிரியா சுந்தர்', 'ராஜேஷ் குமார்'];

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);

const authors = await Author.find({ name: { $in: NAMES } })
  .populate('user', 'name email role status')
  .select('name slug status user')
  .lean();

const users = await User.find({ role: ROLES.AUTHOR, name: { $in: NAMES } })
  .select('name email role status')
  .lean();

const activeForArticle = await Author.find({ status: 'active' })
  .sort({ name: 1 })
  .select('name slug status')
  .lean();

console.log(
  JSON.stringify(
    {
      namedAuthors: authors,
      authorUsers: users,
      activeAuthorCount: activeForArticle.length,
      namedInActiveList: activeForArticle
        .filter((a) => NAMES.includes(a.name))
        .map((a) => a.name),
    },
    null,
    2
  )
);

await mongoose.disconnect();
