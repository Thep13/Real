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
  for (const p of ['/', '/category/หนังใหม่-2026/']) {
    try {
      const start = Date.now();
      const html = await fetchHtml(BASE_URL + p);
      const $ = cheerio.load(html);
      results.push({
        path: p, ms: Date.now() - start, length: html.length,
        title: $('title').text().slice(0, 80),
        cards: $('article.film-card').length,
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

      metas.push({ slug, url: href, name, poster, quality, imdb });
    });

    const hasNext = $('a.next.page-numbers, a.page-numbers[rel="next"]').length > 0;
    const result = { metas, page, hasNext, cat };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ metas: [], page: 1, hasNext: false, error: e.message });
  }
});

// ---------------- Meta API (ใช้ url จาก client) ----------------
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

    const iframe = $('.playback iframe, iframe.res-iframe').first();
    let iframeSrc = iframe.attr('src') || '';

    if (iframeSrc) {
      if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
      else if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;
      else if (!iframeSrc.startsWith('http')) iframeSrc = BASE_URL + '/' + iframeSrc;
    }

    const title = $('h1').first().text().trim() || slug;
    const poster = $('.small-poster').first().attr('src') || $('.watch-title img').first().attr('src') || '';
    const imdb = $('.film-info p:contains("IMDb")').text().replace('IMDb', '').trim();

    const result = { slug, name: title, poster, imdb, iframeSrc, referer: pageUrl };
    if (iframeSrc) setCache(cacheKey, result, 2 * 60 * 1000);
    res.json(result);
  } catch (e) {
    res.json({ error: e.message });
  }
});

// ---------------- Proxy-Player (iframe embed) ----------------
app.get('/proxy-player', async (req, res) => {
  try {
    let target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    if (!target) return res.status(400).send('missing url');

    // normalize
    if (target.startsWith('//')) target = 'https:' + target;
    if (target.startsWith('/')) target = BASE_URL + target;
    if (!target.startsWith('http')) return res.status(400).send('invalid url');

    let finalTarget = target;
    try {
      const u = new URL(target);
      if (u.searchParams.get('streamhls_ticket') === '1') {
        const b64 = u.searchParams.get('target');
        if (b64) {
          const decoded = Buffer.from(b64, 'base64').toString('utf8');
          if (decoded.startsWith('http')) finalTarget = decoded;
        }
      }
    } catch(e) {
      return res.status(400).send('bad url: ' + e.message);
    }

    console.log('[proxy-player] target=', target.slice(0,150), 'final=', finalTarget.slice(0,150));

    const r = await axios.get(finalTarget, {
      responseType: 'text',
      headers: {
        'User-Agent': UA,
        'Referer': ref,
        'Origin': BASE_URL,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8'
      },
      timeout: 20000, maxRedirects: 5, validateStatus: () => true
    });

    let html = typeof r.data === 'string' ? r.data : '';
    console.log('[proxy-player] status=', r.status, 'len=', html.length);

    // ลบ meta refresh
    html = html.replace(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*>/gi, '');

    const baseHost = new URL(finalTarget).origin;

    // rewrite relative src/href → host ต้นทาง
    html = html.replace(/(src|href)=["'](\/[^"']*)["']/gi, (m, attr, p) => {
      return attr + '="' + baseHost + p + '"';
    });

    // rewrite m3u8 → /proxy
    html = html.replace(/(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/gi, (m) => {
      return '/proxy?url=' + encodeURIComponent(m) + '&ref=' + encodeURIComponent(ref);
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache');
    return res.send(html);
  } catch (e) {
    console.log('[proxy-player err]', e.message);
    res.status(500).send('player proxy error: ' + e.message);
  }
});

// ---------------- Stream API (ดึง m3u8 จาก embed) ----------------
app.get('/api/stream/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const url = req.query.url;
    const cacheKey = 'stream:' + slug;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    if (!url) return res.json({ url: '', error: 'missing url param' });

    const pageHtml = await fetchHtml(url);
    const $ = cheerio.load(pageHtml);
    let iframeSrc = $('.playback iframe, iframe.res-iframe').first().attr('src') || '';
    if (!iframeSrc) return res.json({ url: '', error: 'no iframe' });

    if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
    if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;

    // decode base64 target
    let embedUrl = iframeSrc;
    try {
      const u = new URL(iframeSrc);
      if (u.searchParams.get('streamhls_ticket') === '1') {
        const b64 = u.searchParams.get('target');
        if (b64) embedUrl = Buffer.from(b64, 'base64').toString('utf8');
      }
    } catch(_) {}

    // fetch embed HTML
    const embedHtml = await axios.get(embedUrl, {
      headers: {
        'User-Agent': UA,
        'Referer': BASE_URL + '/',
        'Origin': BASE_URL
      },
      timeout: 20000, maxRedirects: 5, validateStatus: () => true,
      responseType: 'text'
    }).then(r => r.data).catch(()=> '');

    // find m3u8/mp4
    const s = (embedHtml || '').replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
    const pats = [
      /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
      /(https?:\/\/[^\s"'<>]+\.mp4(?:\?[^\s"'<>]*)?)/i
    ];
    let finalUrl = '';
    for (const p of pats) {
      const m = s.match(p);
      if (m && m[1]) { finalUrl = m[1]; break; }
    }

    if (!finalUrl) return res.json({ url: '', error: 'no m3u8 in embed', embedPreview: s.slice(0, 500) });

    const result = { url: finalUrl, referer: BASE_URL + '/' };
    setCache(cacheKey, result, 2 * 60 * 1000);
    res.json(result);
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// ---------------- Proxy (m3u8/ts/mp4) ----------------
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    if (!target) return res.status(400).send('missing url');

    const headers = {
      'User-Agent': UA, 'Referer': ref, 'Origin': BASE_URL,
      'Accept': '*/*', 'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
      'Cookie': cookieJar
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

      metas.push({ slug, url: href, name, poster, quality, imdb });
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
  console.log('037HDDMovie Web TV running on http://localhost:' + PORT);
});
