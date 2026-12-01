import mongoose from 'mongoose';
import { GridFSBucket, ObjectId } from 'mongodb';
import fs from 'fs';

const BUCKET = 'brandAssets';

const getBucket = () => {
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB not connected');
  return new GridFSBucket(db, { bucketName: BUCKET });
};

/** Store a local file in GridFS (survives Render disk wipes). Returns file id string. */
export const storeBrandFileInGridFs = (filePath, { filename, contentType, metadata = {} } = {}) =>
  new Promise((resolve, reject) => {
    if (!filePath || !fs.existsSync(filePath)) {
      reject(new Error('Brand file missing on disk'));
      return;
    }
    const bucket = getBucket();
    const safeName = filename || pathBasename(filePath);
    const uploadStream = bucket.openUploadStream(safeName, {
      contentType: contentType || 'application/octet-stream',
      metadata: { ...metadata, storedAt: new Date().toISOString() },
    });
    fs.createReadStream(filePath)
      .pipe(uploadStream)
      .on('error', reject)
      .on('finish', () => resolve(String(uploadStream.id)));
  });

export const deleteBrandGridFsId = async (id) => {
  if (!id || !ObjectId.isValid(String(id))) return;
  try {
    const bucket = getBucket();
    await bucket.delete(new ObjectId(String(id)));
  } catch {
    /* already gone */
  }
};

export const openBrandDownloadStream = (id) => {
  if (!id || !ObjectId.isValid(String(id))) {
    throw new Error('Invalid brand asset id');
  }
  const bucket = getBucket();
  return bucket.openDownloadStream(new ObjectId(String(id)));
};

export const findBrandGridFsFile = async (id) => {
  if (!id || !ObjectId.isValid(String(id))) return null;
  const bucket = getBucket();
  const files = await bucket.find({ _id: new ObjectId(String(id)) }).limit(1).toArray();
  return files[0] || null;
};

const pathBasename = (p) => {
  const parts = String(p).replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || 'brand-asset';
};
