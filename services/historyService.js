/**
 * Live “On this day” history from Wikipedia (no API key).
 * English + Tamil Wikipedia · Asia/Kolkata date · Tamil Nadu focus tab.
 */

const cache = { key: '', data: null, at: 0 };
const CACHE_MS = 20 * 1000;

const TN_RE =
  /tamil\s*nadu|tamilnadu|தமிழ்நாடு|chennai|madras|madurai|coimbatore|trichy|tiruchirappalli|salem|thanjavur|tanjore|kanchipuram|vellore|tirunelveli|kancheepuram|pondicherry|puducherry|chola|pandya|pallava|chera|periyar|annadurai|karunanidhi|jayalalithaa|mgr|m\.?\s*g\.?\s*ramachandran|bharathiar|bharathi|thiruvalluvar|valluvar|kamaraj|raja\s*raja|rajendra\s*chola|meenakshi|marina|ooty|nilgiris|குமரி|சென்னை|மதுரை|கோவை|திருச்சி|சோழ|பாண்டிய|பல்லவ|பெரியார்|அண்ணாதுரை|கருணாநிதி|ஜெயலலிதா|பாரதியார்|திருவள்ளுவர்|காமராஜர்/i;

const INDIA_RE =
  /india|இந்திய|tamil|தமிழ்|chennai|madras|delhi|mumbai|bengal|kerala|gandhi|nehru|காந்தி|நேரு/i;

const HAS_TAMIL_SCRIPT = /[\u0B80-\u0BFF]/;

const istParts = () => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'long',
    hour12: false,
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return {
    year: Number(get('year')),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
    weekday: get('weekday'),
  };
};

const fetchJson = async (url) => {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'GreatIndiaNews/1.0 (today-in-history; https://thegreatindianews.com)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.detail || data?.title || `HTTP ${res.status}`);
  return data;
};

const mapItems = (list = [], kind, { lang = 'en' } = {}) =>
  (Array.isArray(list) ? list : [])
    .map((row, i) => {
      const page = row.pages?.[0] || {};
      const thumb = page.thumbnail?.source || page.originalimage?.source || '';
      const title = page.titles?.normalized || page.title || '';
      const text = String(row.text || page.description || title || '').trim();
      if (!text) return null;
      const blob = `${text} ${title}`;
      const tamilNadu = TN_RE.test(blob);
      const india = tamilNadu || INDIA_RE.test(blob);
      const isTamil = lang === 'ta' || HAS_TAMIL_SCRIPT.test(blob);
      return {
        id: `${kind}-${lang}-${row.year || 'x'}-${i}`,
        kind,
        lang,
        year: row.year ?? null,
        text,
        title,
        thumbnail: thumb,
        url: page.content_urls?.desktop?.page || page.content_urls?.mobile?.page || '',
        india,
        tamilNadu,
        isTamil,
      };
    })
    .filter(Boolean)
    .sort(
      (a, b) =>
        Number(b.tamilNadu) - Number(a.tamilNadu) ||
        Number(b.india) - Number(a.india) ||
        (b.year || 0) - (a.year || 0)
    );

const mergeUnique = (primary = [], extra = [], limit = 30) => {
  const out = [...primary];
  extra.forEach((e) => {
    if (
      !out.find(
        (x) =>
          x.year === e.year &&
          (x.title === e.title || x.text.slice(0, 40) === e.text.slice(0, 40))
      )
    ) {
      out.push(e);
    }
  });
  return out.slice(0, limit);
};

export const fetchTodayInHistory = async ({ force = false } = {}) => {
  const p = istParts();
  const dateKey = `${p.month}-${p.day}`;
  if (!force && cache.data && cache.key === dateKey && Date.now() - cache.at < CACHE_MS) {
    return {
      ...cache.data,
      clock: `${p.hour}:${p.minute}:${p.second}`,
      fetchedAt: new Date().toISOString(),
    };
  }

  const mm = p.month;
  const dd = p.day;
  let en = {};
  let ta = {};
  try {
    const [enRes, taRes] = await Promise.allSettled([
      fetchJson(`https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/${mm}/${dd}`),
      fetchJson(`https://ta.wikipedia.org/api/rest_v1/feed/onthisday/all/${mm}/${dd}`),
    ]);
    if (enRes.status === 'fulfilled') en = enRes.value;
    if (taRes.status === 'fulfilled') ta = taRes.value;
  } catch {
    /* keep empty */
  }

  const enSelected = mapItems(en.selected?.length ? en.selected : en.events, 'event', { lang: 'en' }).slice(0, 24);
  const enEvents = mapItems(en.events, 'event', { lang: 'en' });
  const mergedEvents = mergeUnique(enSelected, enEvents, 30);

  const taSelected = mapItems(ta.selected, 'ta', { lang: 'ta' });
  const taEvents = mapItems(ta.events, 'ta', { lang: 'ta' });
  const taBirths = mapItems(ta.births, 'ta-birth', { lang: 'ta' });
  const taDeaths = mapItems(ta.deaths, 'ta-death', { lang: 'ta' });
  const taHolidays = mapItems(ta.holidays, 'ta-holiday', { lang: 'ta' });
  const tamilEvents = mergeUnique(taSelected, [...taEvents, ...taBirths, ...taDeaths, ...taHolidays], 24);

  const enBirths = mapItems(en.births, 'birth', { lang: 'en' });
  const enDeaths = mapItems(en.deaths, 'death', { lang: 'en' });
  const enHolidays = mapItems(en.holidays, 'holiday', { lang: 'en' });

  // Tamil Nadu history: TN-tagged items from EN + TA (prefer Tamil text)
  const tnPool = [
    ...tamilEvents.filter((x) => x.tamilNadu || x.isTamil),
    ...mergedEvents.filter((x) => x.tamilNadu),
    ...enBirths.filter((x) => x.tamilNadu),
    ...enDeaths.filter((x) => x.tamilNadu),
    ...enHolidays.filter((x) => x.tamilNadu),
    // If TN-specific sparse, keep India+Tamil Wikipedia entries as fallback
    ...tamilEvents,
  ];
  const tamilNaduEvents = mergeUnique([], tnPool, 20).map((row) => ({
    ...row,
    isTamil: row.isTamil || HAS_TAMIL_SCRIPT.test(`${row.text} ${row.title}`),
  }));

  const payload = {
    dateKey,
    dateLabel: `${p.weekday}, ${Number(p.day)} ${new Date(2000, Number(p.month) - 1, 1).toLocaleString('en-GB', { month: 'long' })}`,
    dateTamil: 'வரலாற்றில் இன்று',
    month: Number(p.month),
    day: Number(p.day),
    clock: `${p.hour}:${p.minute}:${p.second}`,
    events: mergedEvents,
    births: enBirths.slice(0, 16),
    deaths: enDeaths.slice(0, 16),
    holidays: enHolidays.slice(0, 10),
    tamilEvents,
    tamilNaduEvents,
    source: mergedEvents.length || tamilEvents.length ? 'wikipedia' : 'empty',
    note: 'Live from Wikipedia (EN + TA) · On this day · IST · Tamil Nadu focus',
    updatedAt: new Date().toISOString(),
  };

  cache.key = dateKey;
  cache.data = payload;
  cache.at = Date.now();
  return payload;
};

export default { fetchTodayInHistory };
