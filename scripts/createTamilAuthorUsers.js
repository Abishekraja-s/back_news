import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Author from '../models/Author.js';
import { ROLES } from '../config/constants.js';
import { syncAuthorProfileForUser } from '../utils/authorUserSync.js';

const AUTHORS = [
  {
    name: 'அர்ஜுன் மேனன்',
    email: 'arjun.menon@author.local',
    password: 'Author@123',
  },
  {
    name: 'கார்த்திக் செல்வம்',
    email: 'karthik.selvam@author.local',
    password: 'Author@123',
  },
  {
    name: 'பிரியா சுந்தர்',
    email: 'priya.sundar@author.local',
    password: 'Author@123',
  },
  {
    name: 'ராஜேஷ் குமார்',
    email: 'rajesh.kumar@author.local',
    password: 'Author@123',
  },
];

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) {
  console.error('Missing MONGODB_URI');
  process.exit(1);
}

await mongoose.connect(uri);

const results = [];

for (const item of AUTHORS) {
  let user = await User.findOne({ email: item.email });
  if (!user) {
    user = await User.findOne({ name: item.name, role: ROLES.AUTHOR });
  }

  if (user) {
    user.name = item.name;
    user.role = ROLES.AUTHOR;
    user.status = 'active';
    if (user.email !== item.email) user.email = item.email;
    await user.save();
  } else {
    user = await User.create({
      name: item.name,
      email: item.email,
      password: item.password,
      role: ROLES.AUTHOR,
      status: 'active',
    });
  }

  const author = await syncAuthorProfileForUser(user);
  results.push({
    name: user.name,
    email: user.email,
    role: user.role,
    userId: String(user._id),
    authorId: author ? String(author._id) : null,
    authorSlug: author?.slug || null,
  });
}

console.log(JSON.stringify({ createdOrUpdated: results.length, results }, null, 2));
await mongoose.disconnect();
