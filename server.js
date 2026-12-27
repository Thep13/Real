const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const BASE_URL = 'https://moviesdoofree.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

// ---------------- Cache ----------------
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
function getCache(k){ const i = cache.get(k); if(!i) return null; if(Date.now()>i.expires){cache.delete(k);return null;} return i.data; }
function setCache(k, d, ttl=CACHE_TTL){ cache.set(k, {data:d, expires:Date.now()+ttl}); }

// ---------------- Fetch ----------------
async function fetchHtml(url){
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': BASE_URL + '/'
  };
  try {
    const res = await axios.get(url, { headers, timeout: 20000, maxRedirects: 5, validateStatus: () => true });
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    console.log('[fetch err]', url, e.message);
    return '';
  }
}

// ---------------- Diag ----------------
app.get('/api/diag', async (req, res) => {
  const results = [];
  for (const p of ['/', '/page/2/']) {
    try {
      const start = Date.now();
      const html = await fetchHtml(BASE_URL + p);
      const $ = cheerio.load(html);
      results.push({
        path: p, ms: Date.now() - start, length: html.length,
        title: $('title').text().slice(0, 80),
        cards: $('.movie-box').length,
        isCloudflare: html.includes('Just a moment') || html.includes('cf-browser-verification')
      });
    } catch (e) {
      results.push({ path: p, error: e.message });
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
        'User-Agent': UA, 'Referer': BASE_URL + '/', 'Origin': BASE_URL,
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
  '/category/บู๊/': '/ดู/category/บู๊/',
  '/category/drama/': '/ดู/category/drama/',
  '/category/ผจญ/': '/ดู/category/ผจญ/',
  '/category/แอนนิเมชั่น/': '/ดู/category/แอนนิเมชั่น/',
  '/category/ตลก/': '/ดู/category/ตลก/',
  '/category/ระทึกขวัญ/': '/ดู/category/ระทึกขวัญ/',
  '/category/thriller-2/': '/ดู/category/thriller-2/'
};

app.get('/api/catalog', async (req, res) => {
  try {
    const cat = CAT_MAP[req.query.cat] || '/';
    const page = parseInt(req.query.page, 10) || 1;
    const cacheKey = 'catalog:' + cat + ':' + page;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const url = page > 1 ? BASE_URL + cat + 'page/' + page + '/' : BASE_URL + cat;
    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();

    $('.movie-box').each((_, el) => {
      const $el = $(el);
      const a = $el.find('.movie-title a').first();
      const href = a.attr('href');
      if (!href) return;
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const imgTag = $el.find('.movie-image img').first();
      let poster = imgTag.attr('src') || '';
      if (poster.startsWith('/')) poster = BASE_URL + poster;

      const name = a.text().trim() || a.attr('title') || imgTag.attr('alt') || slug;
      const imdb = $el.find('.movie-imdb span').text().trim();
      const quality = $el.find('.movie-corner').text().trim();

      metas.push({ slug, url: href, name, poster, imdb, quality });
    });

    const hasNext = $('a.next').length > 0;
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

    if (!url) return res.json({ error: 'missing url param', slug });

    const pageUrl = url;
    const html = await fetchHtml(pageUrl);
    const $ = cheerio.load(html);

    let iframeSrc = $('.entry-content iframe, #sr-player-container iframe').first().attr('src') || '';
    if (iframeSrc) {
      if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
      else if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;
    }

    const title = $('h1, .px-movie-header').first().text().trim() || slug;
    const poster = $('.px-left img').first().attr('src') || '';
    const imdb = $('.px-movie-info').text().trim();

    const result = { slug, name: title, poster, imdb, iframeSrc, referer: pageUrl };
    setCache(cacheKey, result, 2 * 60 * 1000);
    res.json(result);
  } catch (e) {
    res.json({ error: e.message });
  }
});

// ---------------- Stream API (ดึง m3u8 จาก play.php) ----------------
app.get('/api/stream/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const url = req.query.url;
    const cacheKey = 'stream:' + slug;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    if (!url) return res.json({ url: '', error: 'missing url param' });

    // 1. fetch หน้า Detail
    const pageHtml = await fetchHtml(url);
    const $ = cheerio.load(pageHtml);
    let iframeSrc = $('.entry-content iframe, #sr-player-container iframe').first().attr('src') || '';
    if (!iframeSrc) return res.json({ url: '', error: 'no iframe' });
    if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
    if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;

    // 2. fetch play.php
    const playRes = await axios.get(iframeSrc, {
      headers: {
        'User-Agent': UA,
        'Referer': url,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      timeout: 20000, maxRedirects: 5, validateStatus: () => true,
      responseType: 'text'
    });
    const playHtml = typeof playRes.data === 'string' ? playRes.data : JSON.stringify(playRes.data);

    // 3. หา m3u8
    const s = playHtml.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
    const pats = [
      /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
      /file:\s*['"](https?:\/\/[^'"]+)['"]/i
    ];
    let m3u8 = '';
    for (const p of pats) {
      const m = s.match(p);
      if (m && m[1]) { m3u8 = m[1]; break; }
    }

    if (!m3u8) {
      return res.json({
        url: '', error: 'no m3u8 found',
        debug: {
          playUrl: iframeSrc,
          playLen: playHtml.length,
          preview: s.slice(0, 1500)
        }
      });
    }

    const result = { url: m3u8, referer: iframeSrc };
    setCache(cacheKey, result, 2 * 60 * 1000);
    res.json(result);
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// ---------------- Proxy (m3u8/ts/mp4 + Range) ----------------
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    if (!target) return res.status(400).send('missing url');

    const headers = {
      'User-Agent': UA, 'Referer': ref, 'Origin': BASE_URL,
      'Accept': '*/*', 'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8'
    };
    if (req.headers.range) headers['Range'] = req.headers.range;

    const r = await axios.get(target, {
      responseType: 'stream', headers, timeout: 30000, maxRedirects: 5, validateStatus: () => true
    });

    const ct = (r.headers['content-type'] || '').toLowerCase();
    const isM3u8 = target.includes('.m3u8') || ct.includes('mpegurl') || ct.includes('m3u8');

    if (isM3u8) {
      const chunks = [];
      for await (const c of r.data) chunks.push(c);
      const text = Buffer.concat(chunks).toString('utf8');
      const base = new URL(target);
      const rewrite = (line) => {
        line = line.trim();
        if (!line) return line;
        if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
          return line.replace(/URI="([^"]+)"/g, (_, u) => {
            const abs = new URL(u, base).toString();
            return 'URI="/proxy?url=' + encodeURIComponent(abs) + '&ref=' + encodeURIComponent(ref) + '"';
          });
        }
        if (line.startsWith('#')) return line;
        const abs = new URL(line, base).toString();
        return '/proxy?url=' + encodeURIComponent(abs) + '&ref=' + encodeURIComponent(ref);
      };
      const rewritten = text.split('\n').map(rewrite).join('\n');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
      return res.send(rewritten);
    }

    let outCt = ct;
    if (!outCt || outCt.includes('octet-stream') || outCt.includes('binary')) {
      if (target.includes('.mp4')) outCt = 'video/mp4';
      else if (target.includes('.ts')) outCt = 'video/mp2t';
      else outCt = 'video/mp4';
    }

    res.status(r.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', outCt);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    if (r.headers['content-length']) res.setHeader('Content-Length', r.headers['content-length']);
    if (r.headers['content-range']) res.setHeader('Content-Range', r.headers['content-range']);

    r.data.pipe(res);
  } catch (e) {
    res.status(500).send('proxy error: ' + e.message);
  }
});

// ---------------- Search API ----------------
app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ metas: [] });
    const cacheKey = 'search:' + q;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const html = await fetchHtml(BASE_URL + '/?s=' + encodeURIComponent(q));
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();

    $('.movie-box').each((_, el) => {
      const $el = $(el);
      const a = $el.find('.movie-title a').first();
      const href = a.attr('href');
      if (!href) return;
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const imgTag = $el.find('.movie-image img').first();
      let poster = imgTag.attr('src') || '';
      if (poster.startsWith('/')) poster = BASE_URL + poster;
      const name = a.text().trim() || a.attr('title') || imgTag.attr('alt') || slug;
      const imdb = $el.find('.movie-imdb span').text().trim();
      const quality = $el.find('.movie-corner').text().trim();

      metas.push({ slug, url: href, name, poster, imdb, quality });
    });

    const result = { metas };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ metas: [], error: e.message });
  }
});

// ---------------- Web UI ----------------
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------------- Start ----------------
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log('MoviesDooFree Web TV running on http://localhost:' + PORT);
});
