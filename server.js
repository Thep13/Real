const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const BASE_URL = 'https://www.037-hddmovies.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

// ---------------- Cache ----------------
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
function getCache(k){ const i = cache.get(k); if(!i) return null; if(Date.now()>i.expires){cache.delete(k);return null;} return i.data; }
function setCache(k, d, ttl=CACHE_TTL){ cache.set(k, {data:d, expires:Date.now()+ttl}); }

// ---------------- Cookie Jar ----------------
let cookieJar = '';
function saveCookies(setCookie){
  if (!setCookie) return;
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  const map = new Map();
  cookieJar.split('; ').filter(Boolean).forEach(c => {
    const i = c.indexOf('='); if (i > 0) map.set(c.slice(0, i), c.slice(i + 1));
  });
  arr.forEach(c => {
    const part = c.split(';')[0]; const i = part.indexOf('=');
    if (i > 0) map.set(part.slice(0, i), part.slice(i + 1));
  });
  cookieJar = Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

// ---------------- Fetch ----------------
async function fetchHtml(url){
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': BASE_URL + '/',
    'Cookie': cookieJar
  };
  try {
    const res = await axios.get(url, { headers, timeout: 20000, maxRedirects: 5, validateStatus: () => true });
    saveCookies(res.headers && res.headers['set-cookie']);
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    console.log('[fetch err]', url, e.message);
    return '';
  }
}

// ---------------- Diag ----------------
app.get('/api/diag', async (req, res) => {
  const results = [];
  for (const path of ['/', '/category/หนังใหม่-2026/']) {
    try {
      const start = Date.now();
      const html = await fetchHtml(BASE_URL + path);
      const $ = cheerio.load(html);
      results.push({
        path,
        ms: Date.now() - start,
        length: html.length,
        title: $('title').text().slice(0, 80),
        cards: $('article.film-card').length,
        isCloudflare: html.includes('Just a moment') || html.includes('cf-browser-verification')
      });
    } catch (e) {
      results.push({ path, error: e.message });
    }
  }
  res.json(results);
});

// ---------------- Image Proxy ----------------
app.get('/proxy-img', async (req, res) => {
  try {
    let target = req.query.url;
    if (!target) return res.status(400).send('missing url');
    if (target.startsWith('/')) target = BASE_URL + target;
    if (target.startsWith('//')) target = 'https:' + target;

    const imgKey = 'img:' + target;
    const cachedImg = getCache(imgKey);
    if (cachedImg) {
      res.setHeader('Content-Type', cachedImg.ct);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(cachedImg.buf);
    }

    const r = await axios.get(target, {
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': UA,
        'Referer': BASE_URL + '/',
        'Origin': BASE_URL,
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      },
      timeout: 20000, maxRedirects: 5, validateStatus: () => true
    });

    const ct = r.headers['content-type'] || 'image/jpeg';
    const buf = Buffer.from(r.data);
    setCache(imgKey, { ct, buf }, 10 * 60 * 1000);
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(buf);
  } catch (e) {
    res.status(500).send('img proxy error: ' + e.message);
  }
});

// ---------------- Catalog API ----------------
const CAT_MAP = {
  '/': '/',
  '/category/netflix/': '/category/netflix/',
  '/category/ดูซีรีย์/': '/category/ดูซีรีย์/',
  '/category/หนังใหม่-2026/': '/category/หนังใหม่-2026/',
  '/category/หนังไทย/': '/category/หนังไทย/',
  '/category/ดูหนังหนังฝรั่ง/': '/category/ดูหนังหนังฝรั่ง/',
  '/category/ดูหนัง-การ์ตูน/': '/category/ดูหนัง-การ์ตูน/'
};

app.get('/api/catalog', async (req, res) => {
  try {
    const cat = CAT_MAP[req.query.cat] || '/';
    const page = parseInt(req.query.page, 10) || 1;
    const cacheKey = 'catalog:' + cat + ':' + page;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const url = cat === '/'
      ? (page > 1 ? BASE_URL + '/page/' + page + '/' : BASE_URL + '/')
      : (page > 1 ? BASE_URL + cat + 'page/' + page + '/' : BASE_URL + cat);

    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();

    $('article.film-card').each((_, el) => {
      const $el = $(el);
      const a = $el.find('a').first();
      const href = a.attr('href');
      if (!href) return;
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const imgTag = $el.find('.film-poster img').first();
      let poster = imgTag.attr('src') || '';
      if (poster.startsWith('/')) poster = BASE_URL + poster;

      const name = $el.find('strong').text().trim() || imgTag.attr('alt') || slug;
      const quality = $el.find('.ribbon').text().trim();
      let imdb = '';
      const small = $el.find('.film-poster small').text().trim();
      if (small) imdb = small.replace('IMDb:', '').trim();

      metas.push({
        slug: slug,
        url: href,
        name: name,
        poster: poster,
        quality: quality,
        imdb: imdb
      });
    });

    const hasNext = $('a.next.page-numbers, a.page-numbers[rel="next"]').length > 0;
    const result = { metas, page, hasNext, cat };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ metas: [], page: 1, hasNext: false, error: e.message });
  }
});

// ---------------- Meta API ----------------
app.get('/api/meta/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const url = req.query.url;
    const cacheKey = 'meta:' + slug;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const pageUrl = url || (BASE_URL + '/' + slug + '/');
    const html = await fetchHtml(pageUrl);
    const $ = cheerio.load(html);

    // หา iframe player
    const iframe = $('.playback iframe, iframe.res-iframe').first();
    let iframeSrc = iframe.attr('src') || '';
    if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
    if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;

    // title, poster, imdb
    const title = $('h1').first().text().trim() || slug;
    const poster = $('.small-poster').first().attr('src') || $('.watch-title img').first().attr('src') || '';
    const imdb = $('.film-info p:contains("IMDb")').text().replace('IMDb', '').trim();

    const result = {
      slug: slug,
      name: title,
      poster: poster,
      imdb: imdb,
      iframeSrc: iframeSrc,
      referer: pageUrl
    };
    if (iframeSrc) setCache(cacheKey, result, 2 * 60 * 1000); // cache สั้น (token หมดอายุ)
    res.json(result);
  } catch (e) {
    res.json({ error: e.message });
  }
});

// ---------------- Serve Web UI ----------------
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------------- Start ----------------
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log('037HDDMovie Web TV running on http://localhost:' + PORT);
});
