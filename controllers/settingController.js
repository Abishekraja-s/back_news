import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Setting from '../models/Setting.js';
import { optimizeBrandMp4 } from '../utils/brandVideoOptimizer.js';
import { formatSmtpError, getMailStatus, sendMail } from '../utils/mail.js';
import {
  storeBrandFileInGridFs,
  deleteBrandGridFsId,
  openBrandDownloadStream,
  findBrandGridFsFile,
} from '../utils/brandAssetStorage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadDir = path.join(__dirname, '../uploads');

export const BRAND_SETTING_KEYS = ['headerLogo', 'footerLogo', 'favicon'];

const DEFAULT_SETTINGS = {
  siteName: 'The Great India News',
  siteNameTamil: 'தி கிரேட் இந்தியா நியூஸ்',
  headerLogo: '',
  footerLogo: '',
  favicon: '',
  logo: '',
  contactEmail: 'contact@thegreatindianews.com',
  contactPhone: '+91 9876543210',
  address: 'Chennai, Tamil Nadu, India',
  socialFacebook: '',
  socialTwitter: '',
  socialInstagram: '',
  socialYoutube: '',
  socialTelegram: '',
  whatsapp_group_link: '',
  footerText: '© 2026 The Great India News. All rights reserved.',
  defaultSeoTitle: 'The Great India News - Latest Tamil News',
  defaultMetaDescription: 'Latest Tamil news from Tamil Nadu, India and World. Breaking news, politics, sports, cinema and more.',
  googleAnalyticsId: '',
  googleAnalyticsPropertyId: '',
  googleTagManagerId: '',
  analyticsEnabled: true,
  searchConsoleVerification: '',
  commentsEnabled: true,
  mailProvider: 'auto',
  resendApiKey: '',
  brevoApiKey: '',
  smtpEnabled: false,
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPassword: '',
  smtpFromName: 'The Great India News',
  smtpFromEmail: '',
  androidAppApk: null,
};

const normalizeApkAsset = (value) => {
  if (!value) return null;
  if (typeof value === 'string') {
    const url = value.trim();
    return url ? { url, fileName: path.basename(url), version: null } : null;
  }
  if (typeof value === 'object' && value.url) {
    return {
      url: value.url,
      fileName: value.fileName || path.basename(value.url),
      version: value.version || null,
      mimeType: value.mimeType || 'application/vnd.android.package-archive',
      size: value.size || null,
    };
  }
  return null;
};

const deleteApkFile = (asset) => {
  const parsed = normalizeApkAsset(asset);
  if (!parsed?.url) return;
  const marker = '/uploads/';
  const idx = parsed.url.indexOf(marker);
  if (idx === -1) return;
  const rel = parsed.url.slice(idx + marker.length).split('?')[0];
  const filePath = path.join(uploadDir, rel);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
};

export const normalizeBrandAsset = (value) => {
  if (!value) return null;
  if (typeof value === 'string') {
    const url = value.trim();
    return url ? { url, version: null, mimeType: null, gridFsId: null } : null;
  }
  if (typeof value === 'object' && value.url) {
    return {
      url: value.url,
      posterUrl: value.posterUrl || null,
      version: value.version || null,
      mimeType: value.mimeType || null,
      optimized: Boolean(value.optimized),
      gridFsId: value.gridFsId || null,
      posterGridFsId: value.posterGridFsId || null,
    };
  }
  return null;
};

const resolveHeaderLogo = (settingsMap) =>
  normalizeBrandAsset(settingsMap.headerLogo) || normalizeBrandAsset(settingsMap.logo);

const buildSettingsResult = (stored = []) => {
  const result = { ...DEFAULT_SETTINGS };
  const map = {};

  stored.forEach((s) => {
    map[s.key] = s.value;
    result[s.key] = s.value;
  });

  result.headerLogo = resolveHeaderLogo(map);
  result.footerLogo = normalizeBrandAsset(map.footerLogo);
  result.favicon = normalizeBrandAsset(map.favicon);
  result.androidAppApk = normalizeApkAsset(map.androidAppApk);

  // Coerce analytics flag (Mixed type may be string/boolean)
  if (result.analyticsEnabled === 'false' || result.analyticsEnabled === false) {
    result.analyticsEnabled = false;
  } else if (
    result.analyticsEnabled === true ||
    result.analyticsEnabled === 'true' ||
    result.analyticsEnabled == null ||
    result.analyticsEnabled === ''
  ) {
    result.analyticsEnabled = true;
  } else {
    result.analyticsEnabled = Boolean(result.analyticsEnabled);
  }

  result.smtpEnabled = result.smtpEnabled === true || result.smtpEnabled === 'true';
  result.smtpSecure = result.smtpSecure === true || result.smtpSecure === 'true';
  result.smtpPort = Number(result.smtpPort) || 587;
  result.mailProvider = String(result.mailProvider || 'auto').toLowerCase();
  result.smtpPasswordSet = Boolean(result.smtpPassword);
  result.resendApiKeySet = Boolean(result.resendApiKey);
  result.brevoApiKeySet = Boolean(result.brevoApiKey);
  delete result.smtpPassword;
  delete result.resendApiKey;
  delete result.brevoApiKey;

  return result;
};

const deleteBrandFile = async (asset) => {
  const parsed = normalizeBrandAsset(asset);
  if (!parsed) return;

  // Durable GridFS copies (preferred)
  if (parsed.gridFsId) await deleteBrandGridFsId(parsed.gridFsId);
  if (parsed.posterGridFsId) await deleteBrandGridFsId(parsed.posterGridFsId);

  // Legacy disk copies (Render disk is ephemeral — best-effort cleanup)
  if (parsed?.url?.startsWith('/uploads/')) {
    const filePath = path.join(uploadDir, path.basename(parsed.url));
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
  if (parsed.posterUrl?.startsWith('/uploads/')) {
    const posterPath = path.join(uploadDir, path.basename(parsed.posterUrl));
    if (fs.existsSync(posterPath)) fs.unlinkSync(posterPath);
  }
};

const resolveUploadsDiskPath = (urlPath) => {
  if (!urlPath || typeof urlPath !== 'string') return null;
  const rel = urlPath.startsWith('/uploads/')
    ? urlPath.slice('/uploads/'.length).split('?')[0]
    : path.basename(urlPath);
  const candidates = [
    path.join(uploadDir, rel),
    path.join(uploadDir, path.basename(rel)),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
};

/**
 * If a brand asset still points at ephemeral /uploads and the file exists on disk,
 * promote it into GridFS and rewrite the setting URL. Safe no-op when file is gone
 * (admin must re-upload on production).
 */
const migrateBrandAssetToGridFs = async (key, value) => {
  const parsed = normalizeBrandAsset(value);
  if (!parsed?.url) return parsed;

  const alreadyGrid =
    parsed.gridFsId &&
    (String(parsed.url).includes('/api/brand-assets/') || String(parsed.url).includes('/brand-assets/'));
  if (alreadyGrid) {
    // Normalize URL shape for clients
    if (!String(parsed.url).startsWith('/api/brand-assets/')) {
      const fixed = {
        ...parsed,
        url: `/api/brand-assets/${parsed.gridFsId}`,
        posterUrl: parsed.posterGridFsId
          ? `/api/brand-assets/${parsed.posterGridFsId}`
          : parsed.posterUrl,
      };
      await Setting.findOneAndUpdate(
        { key },
        { key, value: fixed, group: 'branding' },
        { upsert: true }
      );
      return fixed;
    }
    return parsed;
  }

  if (!String(parsed.url).startsWith('/uploads/')) return parsed;

  const diskPath = resolveUploadsDiskPath(parsed.url);
  if (!diskPath) return parsed;

  try {
    const gridFsId = await storeBrandFileInGridFs(diskPath, {
      filename: path.basename(diskPath),
      contentType: parsed.mimeType || 'application/octet-stream',
      metadata: { brandKey: key, migratedFrom: parsed.url },
    });

    let posterGridFsId = parsed.posterGridFsId || null;
    let posterUrl = parsed.posterUrl || null;
    if (parsed.posterUrl?.startsWith('/uploads/')) {
      const posterDisk = resolveUploadsDiskPath(parsed.posterUrl);
      if (posterDisk) {
        posterGridFsId = await storeBrandFileInGridFs(posterDisk, {
          filename: path.basename(posterDisk),
          contentType: 'image/jpeg',
          metadata: { brandKey: key, kind: 'poster', migratedFrom: parsed.posterUrl },
        });
        posterUrl = `/api/brand-assets/${posterGridFsId}`;
      }
    } else if (posterGridFsId) {
      posterUrl = `/api/brand-assets/${posterGridFsId}`;
    }

    const asset = {
      url: `/api/brand-assets/${gridFsId}`,
      version: Date.now(),
      mimeType: parsed.mimeType || null,
      optimized: Boolean(parsed.optimized),
      gridFsId,
      ...(posterUrl ? { posterUrl, posterGridFsId } : {}),
    };

    await Setting.findOneAndUpdate(
      { key },
      { key, value: asset, group: 'branding' },
      { upsert: true }
    );
    return normalizeBrandAsset(asset);
  } catch (err) {
    console.warn(`[brand] migrate ${key} failed:`, err.message);
    return parsed;
  }
};

const migrateAllBrandAssets = async (data) => {
  for (const key of BRAND_SETTING_KEYS) {
    if (!data[key]) continue;
    data[key] = await migrateBrandAssetToGridFs(key, data[key]);
  }
  // Legacy "logo" key → treat as header if header empty
  if (data.logo && !data.headerLogo) {
    data.headerLogo = await migrateBrandAssetToGridFs('headerLogo', data.logo);
  }
  return data;
};

export const getSettings = async (req, res, next) => {
  try {
    const settings = await Setting.find();
    const data = await migrateAllBrandAssets(buildSettingsResult(settings));
    data.mailStatus = await getMailStatus();
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/** Admin: verify Resend/Brevo/SMTP with a one-off message */
export const sendTestEmail = async (req, res, next) => {
  try {
    const to = String(req.body?.to || '').trim().toLowerCase();
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ success: false, message: 'Enter a valid test email address.' });
    }

    await sendMail({
      to,
      subject: 'Test email — The Great India News',
      text: 'This is a test email from Admin → Settings. Mail is working.',
      html: '<p>This is a <strong>test email</strong> from Admin → Settings.</p><p>Mail is working.</p>',
    });

    res.json({ success: true, message: `Test email sent to ${to}` });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: formatSmtpError(error),
    });
  }
};

export const updateSettings = async (req, res, next) => {
  try {
    const updates = { ...(req.body || {}) };

    if (Object.prototype.hasOwnProperty.call(updates, 'analyticsEnabled')) {
      updates.analyticsEnabled = Boolean(updates.analyticsEnabled);
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'smtpEnabled')) {
      updates.smtpEnabled = Boolean(updates.smtpEnabled);
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'smtpSecure')) {
      updates.smtpSecure = Boolean(updates.smtpSecure);
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'smtpPort')) {
      updates.smtpPort = Number(updates.smtpPort) || 587;
    }

    // Keep existing secrets when admin leaves fields blank
    if (
      Object.prototype.hasOwnProperty.call(updates, 'smtpPassword')
      && String(updates.smtpPassword || '').trim() === ''
    ) {
      delete updates.smtpPassword;
    }
    if (
      Object.prototype.hasOwnProperty.call(updates, 'resendApiKey')
      && String(updates.resendApiKey || '').trim() === ''
    ) {
      delete updates.resendApiKey;
    }
    if (
      Object.prototype.hasOwnProperty.call(updates, 'brevoApiKey')
      && String(updates.brevoApiKey || '').trim() === ''
    ) {
      delete updates.brevoApiKey;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'mailProvider')) {
      const allowed = new Set(['auto', 'resend', 'brevo', 'smtp']);
      const next = String(updates.mailProvider || 'auto').toLowerCase();
      updates.mailProvider = allowed.has(next) ? next : 'auto';
    }
    delete updates.smtpPasswordSet;
    delete updates.resendApiKeySet;
    delete updates.brevoApiKeySet;

    for (const [key, value] of Object.entries(updates)) {
      if (BRAND_SETTING_KEYS.includes(key)) continue;
      if (key === 'androidAppApk') {
        // Clear APK when admin removes it from settings
        if (!value) {
          const existing = await Setting.findOne({ key: 'androidAppApk' });
          deleteApkFile(existing?.value);
          await Setting.findOneAndUpdate(
            { key: 'androidAppApk' },
            { key: 'androidAppApk', value: null, group: 'app' },
            { upsert: true, new: true }
          );
        }
        continue;
      }
      const group =
        key.startsWith('smtp') || key === 'mailProvider' || key === 'resendApiKey' || key === 'brevoApiKey'
          ? 'email'
          : key.startsWith('google') || key === 'analyticsEnabled'
            ? 'analytics'
            : 'general';
      await Setting.findOneAndUpdate(
        { key },
        { key, value, group },
        { upsert: true, new: true }
      );
    }

    res.json({ success: true, message: 'Settings updated' });
  } catch (error) {
    next(error);
  }
};

export const getPublicSettings = async (req, res, next) => {
  try {
    const settings = await Setting.find({
      key: {
        $in: [
          'siteName',
          'siteNameTamil',
          'headerLogo',
          'footerLogo',
          'favicon',
          'logo',
          'contactEmail',
          'contactPhone',
          'socialFacebook',
          'socialTwitter',
          'socialInstagram',
          'socialYoutube',
          'socialTelegram',
          'whatsapp_group_link',
          'footerText',
          'commentsEnabled',
          'googleAnalyticsId',
          'googleAnalyticsPropertyId',
          'googleTagManagerId',
          'analyticsEnabled',
          'androidAppApk',
        ],
      },
    });

    const data = await migrateAllBrandAssets(buildSettingsResult(settings));
    res.set('Cache-Control', 'public, max-age=120, stale-while-revalidate=600');
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const uploadBrandSetting = async (req, res, next) => {
  try {
    const type = req.body?.type || req.query?.type;

    if (!BRAND_SETTING_KEYS.includes(type)) {
      if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Invalid brand asset type' });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    const existing = await Setting.findOne({ key: type });

    let finalPath = req.file.path;
    let posterPath = null;
    let optimized = false;

    if (req.file.mimetype === 'video/mp4') {
      const result = await optimizeBrandMp4(req.file.path);
      finalPath = result.videoPath;
      posterPath = result.posterPath;
      optimized = result.optimized;
    }

    // Persist in MongoDB GridFS so logos survive Render redeploys / disk wipes
    const gridFsId = await storeBrandFileInGridFs(finalPath, {
      filename: path.basename(finalPath),
      contentType: req.file.mimetype,
      metadata: { brandKey: type },
    });

    let posterGridFsId = null;
    if (posterPath && fs.existsSync(posterPath)) {
      posterGridFsId = await storeBrandFileInGridFs(posterPath, {
        filename: path.basename(posterPath),
        contentType: 'image/jpeg',
        metadata: { brandKey: type, kind: 'poster' },
      });
    }

    const asset = {
      // Stable API URL (not ephemeral /uploads on Render)
      url: `/api/brand-assets/${gridFsId}`,
      version: Date.now(),
      mimeType: req.file.mimetype,
      optimized,
      gridFsId,
    };

    if (posterGridFsId) {
      asset.posterUrl = `/api/brand-assets/${posterGridFsId}`;
      asset.posterGridFsId = posterGridFsId;
    }

    const setting = await Setting.findOneAndUpdate(
      { key: type },
      { key: type, value: asset, group: 'branding' },
      { upsert: true, new: true }
    );

    // Only remove previous asset after the new one is safely stored
    await deleteBrandFile(existing?.value);

    // Keep a local /uploads cache in development for faster preview; delete on production
    // after GridFS persist (Render disk is ephemeral anyway).
    if (process.env.NODE_ENV === 'production') {
      try {
        if (finalPath && fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        if (posterPath && fs.existsSync(posterPath)) fs.unlinkSync(posterPath);
        if (req.file?.path && req.file.path !== finalPath && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
      } catch {
        /* ignore */
      }
    }

    res.json({
      success: true,
      message: `${type} updated`,
      data: {
        key: type,
        asset: normalizeBrandAsset(setting.value),
      },
    });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    next(error);
  }
};

/** Stream brand logo/video from MongoDB GridFS (public, cacheable). */
export const streamBrandAsset = async (req, res, next) => {
  try {
    const id = req.params.id;
    const file = await findBrandGridFsFile(id);
    if (!file) {
      return res.status(404).json({ success: false, message: 'Brand asset not found' });
    }

    const contentType = file.contentType || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (file.length != null) res.setHeader('Content-Length', String(file.length));

    const download = openBrandDownloadStream(id);
    download.on('error', (err) => next(err));
    download.pipe(res);
  } catch (error) {
    next(error);
  }
};

export const uploadAndroidApkSetting = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No APK file uploaded' });
    }

    const existing = await Setting.findOne({ key: 'androidAppApk' });
    deleteApkFile(existing?.value);

    const asset = {
      url: `/uploads/apk/${req.file.filename}`,
      fileName: req.file.originalname || req.file.filename,
      version: Date.now(),
      mimeType: req.file.mimetype || 'application/vnd.android.package-archive',
      size: req.file.size || null,
    };

    const setting = await Setting.findOneAndUpdate(
      { key: 'androidAppApk' },
      { key: 'androidAppApk', value: asset, group: 'app' },
      { upsert: true, new: true }
    );

    res.json({
      success: true,
      message: 'Web app APK updated',
      data: {
        key: 'androidAppApk',
        asset: normalizeApkAsset(setting.value),
      },
    });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    next(error);
  }
};

export { DEFAULT_SETTINGS };
