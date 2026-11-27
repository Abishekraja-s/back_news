import { ROLES } from './constants.js';

/**
 * Admin modules. Each can expose view + optional create/edit/delete action keys.
 * Flat permission keys stored in DB:
 *   articles | articles-create | articles-edit | articles-delete
 */
export const ADMIN_MODULES = [
  { key: 'dashboard', label: 'Dashboard', path: '/admin', actions: [] },
  {
    key: 'articles',
    label: 'Articles',
    path: '/admin/articles',
    actions: ['create', 'edit', 'delete'],
    createPath: '/admin/articles/create',
  },
  { key: 'categories', label: 'Categories', path: '/admin/categories', actions: ['create', 'edit', 'delete'] },
  { key: 'media', label: 'Media', path: '/admin/media', actions: ['create', 'delete'] },
  { key: 'albums', label: 'Album', path: '/admin/albums', actions: ['create', 'edit', 'delete'] },
  { key: 'breaking-news', label: 'Breaking News', path: '/admin/breaking-news', actions: ['create', 'edit', 'delete'] },
  { key: 'advertisements', label: 'Advertisements', path: '/admin/advertisements', actions: ['create', 'edit', 'delete'] },
  { key: 'event-gif', label: 'Event GIF', path: '/admin/event-gif', actions: ['create', 'edit', 'delete'] },
  { key: 'adsense', label: 'AdSense Placement', path: '/admin/adsense', actions: ['create', 'edit', 'delete'] },
  { key: 'google-analytics', label: 'Google Analytics', path: '/admin/google-analytics', actions: ['edit'] },
  { key: 'features', label: 'Features', path: '/admin/features', actions: ['edit'] },
  { key: 'feature-content', label: 'Feature Content', path: '/admin/feature-content', actions: ['create', 'edit', 'delete'] },
  { key: 'marketplace', label: 'Marketplace', path: '/admin/marketplace', actions: ['create', 'edit', 'delete'] },
  { key: 'matrimony', label: 'Matrimony', path: '/admin/matrimony', actions: ['create', 'edit', 'delete'] },
  { key: 'astrology', label: 'Astrology', path: '/admin/astrology', actions: ['edit'] },
  { key: 'youtube-slider', label: 'YouTube Slider', path: '/admin/youtube-slider', actions: ['create', 'edit', 'delete'] },
  { key: 'instagram-posts', label: 'Instagram Posts', path: '/admin/instagram-posts', actions: ['create', 'edit', 'delete'] },
  { key: 'google-news', label: 'Google News', path: '/admin/google-news', actions: ['create', 'edit', 'delete'] },
  { key: 'rss-feed', label: 'RSS Feed', path: '/admin/rss-feed', actions: ['create', 'edit', 'delete'] },
  { key: 'travel-notifications', label: 'Travel Notifications', path: '/admin/travel-notifications', actions: ['create', 'edit', 'delete'] },
  { key: 'sports-live', label: 'Sports Live Updates', path: '/admin/sports-live', actions: ['create', 'edit', 'delete'] },
  {
    key: 'government-notifications',
    label: 'Government Notifications',
    path: '/admin/government-notifications',
    actions: ['create', 'edit', 'delete'],
  },
  { key: 'aeo-geo', label: 'AEO & GEO', path: '/admin/aeo-geo', actions: ['create', 'edit', 'delete'] },
  { key: 'menu-management', label: 'Menu Management', path: '/admin/page-menu', actions: ['edit'] },
  {
    key: 'users',
    label: 'Users',
    path: '/admin/users',
    actions: ['create', 'edit', 'delete'],
  },
  { key: 'role-permissions', label: 'Role Permissions', path: '/admin/role-permissions', actions: ['edit'] },
  { key: 'database-backup', label: 'Database Backup', path: '/admin/database-backup', actions: ['create', 'delete'] },
  { key: 'settings', label: 'Settings', path: '/admin/settings', actions: ['edit'] },
];

export const ACTION_LABELS = {
  create: 'Add',
  edit: 'Edit',
  delete: 'Delete',
};

/** Expand modules → flat list used by sidebar + permission checkboxes */
export const buildAdminPages = () => {
  const pages = [];
  for (const mod of ADMIN_MODULES) {
    pages.push({
      key: mod.key,
      label: mod.label,
      path: mod.path,
      module: mod.key,
      action: 'view',
    });
    for (const action of mod.actions || []) {
      pages.push({
        key: `${mod.key}-${action}`,
        label: `${mod.label} — ${ACTION_LABELS[action] || action}`,
        path: action === 'create' && mod.createPath ? mod.createPath : mod.path,
        module: mod.key,
        action,
      });
    }
  }
  return pages;
};

export const ADMIN_PAGES = buildAdminPages();
export const ALL_ADMIN_PAGE_KEYS = ADMIN_PAGES.map((p) => p.key);

const withModuleCrud = (moduleKey) => {
  const mod = ADMIN_MODULES.find((m) => m.key === moduleKey);
  if (!mod) return [moduleKey];
  return [moduleKey, ...(mod.actions || []).map((a) => `${moduleKey}-${a}`)];
};

const contentModules = [
  'articles',
  'categories',
  'media',
  'albums',
  'breaking-news',
  'advertisements',
  'event-gif',
  'features',
  'feature-content',
  'marketplace',
  'matrimony',
  'astrology',
  'youtube-slider',
  'instagram-posts',
  'google-news',
  'rss-feed',
  'travel-notifications',
  'sports-live',
  'government-notifications',
  'aeo-geo',
  'menu-management',
];

const editorPages = [
  'dashboard',
  ...contentModules.flatMap(withModuleCrud),
  'adsense',
  'adsense-create',
  'adsense-edit',
  'adsense-delete',
  'google-analytics',
  'google-analytics-edit',
];

export const DEFAULT_ROLE_PERMISSIONS = {
  [ROLES.SUPER_ADMIN]: [...ALL_ADMIN_PAGE_KEYS],
  [ROLES.EDITOR]: editorPages.filter((k) => ALL_ADMIN_PAGE_KEYS.includes(k)),
  [ROLES.REPORTER]: [
    'dashboard',
    ...withModuleCrud('articles'),
    ...withModuleCrud('media'),
    ...withModuleCrud('albums'),
    ...withModuleCrud('breaking-news'),
  ].filter((k) => ALL_ADMIN_PAGE_KEYS.includes(k)),
  [ROLES.AUTHOR]: [
    'dashboard',
    'articles',
    'articles-create',
    'articles-edit',
    'media',
    'media-create',
  ].filter((k) => ALL_ADMIN_PAGE_KEYS.includes(k)),
  [ROLES.AD_MANAGER]: [
    'dashboard',
    ...withModuleCrud('advertisements'),
    ...withModuleCrud('event-gif'),
    ...withModuleCrud('adsense'),
    'google-analytics',
    'google-analytics-edit',
  ].filter((k) => ALL_ADMIN_PAGE_KEYS.includes(k)),
  [ROLES.SELLER]: [],
  [ROLES.MATRIMONY]: [],
};

/** Map admin pathname to permission page key */
export const pathToPageKey = (pathname) => {
  if (!pathname || !pathname.startsWith('/admin')) return null;
  if (pathname === '/admin') return 'dashboard';
  if (pathname.startsWith('/admin/articles/create')) return 'articles-create';
  if (pathname.startsWith('/admin/articles/edit')) return 'articles-edit';
  if (pathname.startsWith('/admin/articles')) return 'articles';
  if (pathname.startsWith('/admin/albums/new')) return 'albums-create';
  if (pathname.startsWith('/admin/albums/edit')) return 'albums-edit';
  if (pathname.startsWith('/admin/role-permissions')) return 'role-permissions';
  if (pathname.startsWith('/admin/matrimony')) return 'matrimony';
  if (pathname.startsWith('/admin/astrology')) return 'astrology';
  if (pathname.startsWith('/admin/page-menu')) return 'menu-management';
  if (pathname.startsWith('/admin/instagram-posts')) return 'instagram-posts';

  const match = ADMIN_MODULES.find(
    (p) => p.path !== '/admin' && (pathname === p.path || pathname.startsWith(`${p.path}/`))
  );
  return match?.key || null;
};

export const ADMIN_ROLES = [
  ROLES.SUPER_ADMIN,
  ROLES.EDITOR,
  ROLES.REPORTER,
  ROLES.AUTHOR,
  ROLES.AD_MANAGER,
  ROLES.SELLER,
  ROLES.MATRIMONY,
];
