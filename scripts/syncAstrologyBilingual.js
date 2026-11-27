/**
 * One-shot: force free Namma bilingual sync for today.
 * Usage: node scripts/syncAstrologyBilingual.js
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import {
  getOrCreateAstrologyConfig,
  syncAstrologyNow,
  countQualityHoroscopesToday,
} from '../services/astrologyService.js';
import { DEFAULT_TIMEZONE } from '../config/astrologyConstants.js';

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) {
  console.error('Missing MONGODB_URI');
  process.exit(1);
}

await mongoose.connect(uri);
const config = await getOrCreateAstrologyConfig();
config.apiProvider = 'free';
config.autoSync = true;
config.syncInProgress = false;
await config.save();

const before = await countQualityHoroscopesToday(config.timezone || DEFAULT_TIMEZONE);
console.log(`Quality before: ${before}/12`);

const result = await syncAstrologyNow('manual');
const after = await countQualityHoroscopesToday(config.timezone || DEFAULT_TIMEZONE);
console.log(JSON.stringify({ result: {
  success: result.success,
  status: result.status,
  date: result.date,
  rasiUpdated: result.rasiUpdated,
  message: result.message,
}, qualityAfter: after }, null, 2));

await mongoose.disconnect();
process.exit(result.success ? 0 : 1);
