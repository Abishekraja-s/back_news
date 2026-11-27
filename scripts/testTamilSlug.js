import slugify from 'slugify';

const title =
  'சரத் பவார் மருத்துவமனையில் அனுமதிக்கப்பட்டதைத் தொடர்ந்து, சுப்ரியா சுலே இந்திய பிள';

console.log('strict ta:', JSON.stringify(slugify(title, { lower: true, strict: true, locale: 'ta' })));
console.log('loose ta:', JSON.stringify(slugify(title, { lower: true, strict: false, locale: 'ta' })));
console.log('strict no locale:', JSON.stringify(slugify(title, { lower: true, strict: true })));

const unicodeSlug = String(title)
  .trim()
  .toLowerCase()
  .replace(/[^\p{L}\p{N}\s-]+/gu, '')
  .replace(/\s+/g, '-')
  .replace(/-+/g, '-')
  .replace(/^-|-$/g, '')
  .slice(0, 80);
console.log('unicode:', JSON.stringify(unicodeSlug));
