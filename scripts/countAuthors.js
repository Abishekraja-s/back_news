import 'dotenv/config';
import mongoose from 'mongoose';
import Author from '../models/Author.js';

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
const all = await Author.find().select('name status').sort({ name: 1 }).lean();
console.log(
  JSON.stringify(
    {
      total: all.length,
      byStatus: all.reduce((acc, a) => {
        acc[a.status || 'unset'] = (acc[a.status || 'unset'] || 0) + 1;
        return acc;
      }, {}),
      names: all.map((a) => `${a.name} [${a.status}]`),
    },
    null,
    2
  )
);
await mongoose.disconnect();
