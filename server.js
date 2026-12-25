const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');

const app = express();
app.use(cors());

const BASE_URL = 'https://www.reelshort.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

// ---------------- Memory Cache ----------------
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

function getCache(key) {
  const item = cache.get(key);
  if (!item) return null;
  if (Date.now() > item.expires) { cache.delete(key); return null; }
  return item.data;
}
function setCache(key, data, ttl = CACHE_TTL) {
  cache.set(key, { data, expires: Date.now() + ttl });
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache.entries()) {
    if (now > v.expires) cache.delete(k);
  }
}, 10 * 60 * 1000);

app.use('/api/catalog', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  next();
});

// ---------------- HTTP ----------------
async function fetchHtml(url, referer = BASE_URL + '/th/') {
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': referer
  };
  const res = await axios.get(url, { headers, timeout: 20000, maxRedirects: 5, validateStatus: () => true });
  return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
}

// ---------------- Extractors ----------------
function findM3u8(text) {
  if (!text) return '';
  const s = (text || '').replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
  const pats = [
    /(https?:\/\/v-mps\.crazymaplestudios\.com\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /"file"\s*:\s*"(https?:[^"]+)"/i,
    /"source"\s*:\s*"(https?:[^"]+)"/i
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m && m[1]) return m[1];
  }
  return '';
}

// ---------------- Web UI ----------------
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>ReelShort TV</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0}
  body{background:#0f0f12;color:#eee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:14px;outline:none;overflow-x:hidden}
  h1{font-size:22px;margin:6px 0 14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .top-btn{background:#e52e2e;color:#fff;border:2px solid transparent;padding:8px 16px;border-radius:8px;font-weight:700;cursor:pointer;font-size:14px}
  .top-btn:focus{outline:none;border-color:#fff;box-shadow:0 0 0 4px rgba(229,46,46,.6);transform:scale(1.06)}
  .search{display:flex;gap:8px;margin-bottom:12px}
  .search input{flex:1;padding:10px;border-radius:8px;border:2px solid #333;background:#1a1a1f;color:#fff;font-size:14px}
  .search input:focus{outline:none;border-color:#e52e2e}
  .search button{padding:10px 14px;border-radius:8px;border:2px solid transparent;background:#e52e2e;color:#fff;font-weight:600;cursor:pointer}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px}
  .card{background:#1b1b20;border-radius:10px;overflow:hidden;cursor:pointer;border:3px solid transparent;transition:transform .15s,border-color .15s}
  .card:focus{outline:none;border-color:#e52e2e;transform:scale(1.05);box-shadow:0 0 0 4px rgba(229,46,46,.4);z-index:1}
  .card .poster{width:100%;aspect-ratio:2/3;background:#26262e;display:flex;align-items:center;justify-content:center;color:#555;font-size:12px;position:relative;overflow:hidden}
  .card img{width:100%;height:100%;object-fit:cover;display:block}
  .card .t{padding:8px;font-size:13px;line-height:1.3}
  .card .lang-badge{position:absolute;top:6px;left:6px;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700;color:#fff;z-index:2;background:#f26118}

  #player{position:fixed;inset:0;background:#000;display:none;flex-direction:column;z-index:999}
  #videoWrap{flex:1;background:#000;position:relative;display:flex;align-items:center;justify-content:center}
  #video{width:100%;height:100%;background:#000;outline:none;object-fit:contain}
  #floatingBar{position:absolute;top:14px;left:14px;right:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;z-index:30;pointer-events:none;flex-wrap:wrap}
  body.is-fullscreen #floatingBar, body.is-fullscreen #tvControls, body.is-fullscreen #status { display:none !important; }
  #floatingBar button{pointer-events:auto;background:rgba(0,0,0,.75);color:#fff;border:2px solid transparent;padding:10px 16px;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer}
  #floatingBar button:focus{outline:none;border-color:#fff;background:#e52e2e}
  #btnBackEp{background:rgba(52,152,219,.85) !important}
  #btnHomePlay{background:rgba(229,46,46,.9) !important}
  .pTitle{color:#fff;font-size:14px;font-weight:600;background:rgba(0,0,0,.65);padding:8px 14px;border-radius:10px;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none}
  #status{position:absolute;top:70px;left:14px;background:rgba(0,0,0,.85);padding:10px 14px;border-radius:8px;font-size:13px;display:none;max-width:85%;z-index:20}
  #bottomPanel{background:#111;border-top:1px solid #222;max-height:34vh;overflow-y:auto}
  #eps{display:flex;flex-wrap:wrap;gap:8px;padding:10px 14px}
  #eps button{background:#2a2a33;color:#eee;border:2px solid transparent;padding:10px 16px;border-radius:6px;font-size:13px;cursor:pointer;font-weight:500}
  #eps button:focus{outline:none;border-color:#fff;box-shadow:0 0 0 3px rgba(229,46,46,.6);background:#3b3b46;transform:scale(1.05)}
  #eps button.active{background:#e52e2e;color:#fff;font-weight:700}
  #tvControls{display:none;position:absolute;bottom:14px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,.85);padding:8px 14px;border-radius:10px;gap:8px;z-index:25;align-items:center}
  #tvControls button{background:#2a2a33;color:#fff;border:2px solid transparent;padding:8px 14px;border-radius:8px;font-size:15px;cursor:pointer}
  #tvControls button:focus{outline:none;border-color:#fff;background:#e52e2e;transform:scale(1.1)}
  #loadMoreBtn{grid-column:1/-1;padding:12px;border-radius:8px;border:2px solid transparent;background:#e52e2e;color:#fff;font-size:14px;font-weight:600;margin-top:10px;cursor:pointer}
  #loadMoreBtn:focus{outline:none;border-color:#fff;box-shadow:0 0 0 3px rgba(229,46,46,.5)}
</style>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.17"></script>
</head>
<body>
<h1>
  <button class="top-btn" onclick="goHome()" tabindex="0">🏠 HOME</button>
  ReelShort TV
</h1>
<div class="search">
  <input id="q" placeholder="ค้นหาซีรี่ย์..." tabindex="0" />
  <button onclick="doSearch()" tabindex="0">ค้นหา</button>
</div>
<div id="grid" class="grid">กำลังโหลด...</div>

<div id="player">
  <div id="videoWrap">
    <div id="floatingBar">
      <button id="btnBackEp" tabindex="0">⬅ กลับไปเลือกตอน</button>
      <div class="pTitle" id="pTitle">กำลังเล่น</div>
      <button id="btnHomePlay" tabindex="0">🏠 HOME</button>
    </div>
    <video id="video" controls playsinline tabindex="0"></video>
    <div id="status"></div>
    <div id="tvControls">
      <button id="btnRew" tabindex="0">⏪ 10s</button>
      <button id="btnPlay" tabindex="0">▶</button>
      <button id="btnFwd" tabindex="0">10s ⏩</button>
      <button id="btnFS" tabindex="0">⛶ เต็มจอ</button>
    </div>
  </div>
  <div id="bottomPanel">
    <div id="eps"></div>
  </div>
</div>

<script>
let currentSeriesId='', currentEpNum=1, currentSeriesName='', currentSeriesPoster='', currentTotalEps=0;
let currentRef='', hls=null;
let currentSearch='', currentPage=1, loading=false;
let lastFocusedCard = null;

const grid=document.getElementById('grid'), player=document.getElementById('player'),
      video=document.getElementById('video'), epsBox=document.getElementById('eps'),
      statusBox=document.getElementById('status'),
      pTitle=document.getElementById('pTitle'), qInput=document.getElementById('q'),
      tvControls=document.getElementById('tvControls'),
      btnPlay=document.getElementById('btnPlay'), btnRew=document.getElementById('btnRew'),
      btnFwd=document.getElementById('btnFwd'), btnFS=document.getElementById('btnFS'),
      btnBackEp=document.getElementById('btnBackEp'), btnHomePlay=document.getElementById('btnHomePlay');

function showStatus(m){ if(!m){statusBox.style.display='none';return;} statusBox.textContent=m; statusBox.style.display='block'; }
function isTV(){ return /TV|Android TV|SmartTV|BRAVIA|Web0S/i.test(navigator.userAgent) || window.innerWidth > 1200; }

function loadCatalog(search, append=false){
  if(loading) return;
  loading=true;
  if(!append){ currentSearch=search||''; currentPage=1; grid.innerHTML='กำลังโหลด...'; }
  const params=new URLSearchParams();
  if(currentSearch) params.set('search', currentSearch);
  params.set('page', currentPage);
  fetch('/api/catalog?'+params.toString()).then(r=>r.json()).then(data=>{
    loading=false;
    if(!append) grid.innerHTML='';
    if(!append && (!data.metas||!data.metas.length)){
      grid.innerHTML='<div style="padding:20px;color:#888">ไม่พบรายการ</div>'; return;
    }
    (data.metas||[]).forEach((m, i)=>{
      const d=document.createElement('div'); d.className='card'; d.tabIndex=0;
      let badges = '';
      if (m.lang === 'dub') badges += '<span class="lang-badge">พากย์</span>';
      const imgHtml=m.poster?'<img src="'+m.poster+'" loading="lazy" onerror="this.style.display=\\'none\\'">':'<div class="poster">ไม่มีปก</div>';
      d.innerHTML='<div class="poster">'+badges+imgHtml+'</div><div class="t">'+m.name+'</div>';
      d.onclick=()=>openSeries(m.slug, m.name, m.poster);
      d.onkeydown=(e)=>{ if(e.key==='Enter'){ e.preventDefault(); openSeries(m.slug, m.name, m.poster); } };
      grid.appendChild(d);
      if(append && i===0) d.focus();
    });
    let btn=document.getElementById('loadMoreBtn');
    if(btn) btn.remove();
    if(data.hasNext){
      btn=document.createElement('button'); btn.id='loadMoreBtn'; btn.textContent='โหลดเพิ่มเติม'; btn.tabIndex=0;
      btn.onclick=()=>{ currentPage+=1; loadCatalog(currentSearch, true); };
      grid.appendChild(btn);
    }
  }).catch(e=>{ loading=false; grid.innerHTML='<div style="padding:20px;color:#e74c3c">Error: '+e.message+'</div>'; });
}

function doSearch(){ loadCatalog(qInput.value.trim(), false); }
loadCatalog('', false);

function goHome(){
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  video.removeAttribute('src');
  player.style.display='none'; tvControls.style.display='none';
  if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  setTimeout(()=>{
    window.scrollTo({top:0, behavior:'instant'});
    const firstCard = lastFocusedCard || grid.querySelector('.card');
    if(firstCard) firstCard.focus();
  }, 150);
}

function backToEpisodes(){
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  try { video.removeAttribute('src'); video.load(); } catch(_) {}
  if(document.fullscreenElement){
    document.exitFullscreen().catch(()=>{});
    document.body.classList.remove('is-fullscreen');
  }
  video.style.display = 'none';
  showStatus('เลือกตอนที่ต้องการเล่นด้านล่าง');
  const active = epsBox.querySelector('button.active') || epsBox.querySelector('button');
  if(active){ active.focus(); active.scrollIntoView({behavior:'smooth', block:'center'}); }
  const bp = document.getElementById('bottomPanel');
  if(bp) bp.scrollIntoView({behavior:'smooth', block:'end'});
}

async function openSeries(slug, seriesName='', poster=''){
  currentSeriesId = slug;
  currentRef = 'https://www.reelshort.com/th/episodes/' + slug;
  currentSeriesName = seriesName || slug;
  currentSeriesPoster = poster || '';
  epsBox.innerHTML='กำลังโหลดตอน...';
  player.style.display='flex';
  pTitle.textContent = currentSeriesName;
  try { video.pause(); } catch(_) {}
  video.removeAttribute('src');
  video.style.display = '';
  if(hls){ hls.destroy(); hls=null; }
  try{
    const res = await fetch('/api/meta/' + encodeURIComponent(slug)).then(r=>r.json());
    currentTotalEps = res.episodes ? res.episodes.length : 0;
    epsBox.innerHTML='';
    if(!res.episodes||!res.episodes.length){ epsBox.innerHTML='<span style="color:#888">ไม่พบตอน</span>'; return; }
    res.episodes.forEach((ep, i)=>{
      const b=document.createElement('button');
      b.textContent=ep.title; b.dataset.epNum=ep.ep; b.tabIndex=0;
      b.onclick=()=>{
        document.querySelectorAll('#eps button').forEach(x=>x.classList.remove('active'));
        b.classList.add('active');
        playEp(ep.slug, ep.ep, ep.title);
      };
      epsBox.appendChild(b);
      if(i===0) setTimeout(()=>b.focus(), 100);
    });
    if(epsBox.querySelector('button')) {
      const first = epsBox.querySelector('button');
      first.classList.add('active');
      playEp(res.episodes[0].slug, res.episodes[0].ep, res.episodes[0].title);
    }
  }catch(e){ epsBox.innerHTML='<span style="color:#e74c3c">Error: '+e.message+'</span>'; }
}

async function enterFullscreen(){
  try {
    const el = document.documentElement;
    if(!document.fullscreenElement){
      if(el.requestFullscreen) await el.requestFullscreen();
      else if(video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    }
    document.body.classList.add('is-fullscreen');
  } catch(_) {}
}
function exitFullscreen(){
  if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  document.body.classList.remove('is-fullscreen');
}

async function playEp(epSlug, epNum, epTitle){
  currentEpNum=epNum; pTitle.textContent = epTitle || ('ตอนที่ ' + epNum);
  video.style.display = '';
  showStatus('กำลังดึงลิงก์เล่น...');
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  try{
    const res = await fetch('/api/stream/' + encodeURIComponent(epSlug)).then(r=>r.json());
    if(!res.url){ showStatus('ดึงลิงก์ไม่ได้: ' + (res.error||'ไม่พบวิดีโอ')); return; }
    const proxied = '/proxy?url=' + encodeURIComponent(res.url) + '&ref=' + encodeURIComponent(res.referer || currentRef);
    showStatus('กำลังเล่น...');
    if(Hls.isSupported() && res.url.includes('.m3u8')){
      hls = new Hls({ xhrSetup:(xhr)=>{ xhr.withCredentials=false; } });
      hls.loadSource(proxied); hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, async ()=>{
        showStatus(''); try { await video.play(); } catch(_) {}
        if(isTV()){ await enterFullscreen(); setTimeout(()=>{ video.focus(); }, 300); }
      });
      hls.on(Hls.Events.ERROR,(_,data)=>{ if(data.fatal) showStatus('HLS Error: '+data.type+' / '+data.details); });
    } else {
      video.src = proxied;
      video.onloadedmetadata = async ()=>{
        try { await video.play(); } catch(_) {}
        if(isTV()) await enterFullscreen();
        showStatus('');
      };
      video.onerror = ()=> showStatus('เล่นวิดีโอไม่ได้ (MIME/format)');
    }
  }catch(e){ showStatus('Error: '+e.message); }
}

btnBackEp.onclick = ()=> backToEpisodes();
btnHomePlay.onclick = ()=> goHome();
btnPlay.onclick = ()=>{ if(video.paused) video.play(); else video.pause(); };
btnRew.onclick = ()=>{ video.currentTime = Math.max(0, video.currentTime - 10); };
btnFwd.onclick = ()=>{ video.currentTime = Math.min(video.duration || 1e9, video.currentTime + 10); };
btnFS.onclick = ()=>{ if(document.fullscreenElement) exitFullscreen(); else enterFullscreen(); };
video.addEventListener('play', ()=>{ btnPlay.textContent='⏸'; });
video.addEventListener('pause', ()=>{ btnPlay.textContent='▶'; });

document.addEventListener('fullscreenchange', ()=>{
  if(document.fullscreenElement) document.body.classList.add('is-fullscreen');
  else document.body.classList.remove('is-fullscreen');
});

document.addEventListener('keydown', (e)=>{
  if(e.key==='Home' || e.keyCode===3){ e.preventDefault(); goHome(); return; }
  if(e.key==='Escape' || e.key==='GoBack' || e.key==='Backspace' || e.keyCode===4){
    if(document.fullscreenElement){ e.preventDefault(); exitFullscreen(); return; }
    if(player.style.display==='flex'){ e.preventDefault(); backToEpisodes(); return; }
  }
  if(e.key==='MediaPlayPause'){ e.preventDefault(); if(video.paused) video.play(); else video.pause(); return; }
  if(e.key==='MediaRewind'){ e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - 10); return; }
  if(e.key==='MediaFastForward'){ e.preventDefault(); video.currentTime = Math.min(video.duration||1e9, video.currentTime + 10); return; }
  if(document.activeElement===qInput && e.key==='Enter'){ e.preventDefault(); doSearch(); return; }
  if(player.style.display==='flex' && !document.activeElement.closest('#floatingBar') && !document.activeElement.closest('#eps') && !document.activeElement.closest('#tvControls')){
    if(e.key==='ArrowLeft'){ e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - 10); return; }
    if(e.key==='ArrowRight'){ e.preventDefault(); video.currentTime = Math.min(video.duration||1e9, video.currentTime + 10); return; }
  }
  if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
    const el = document.activeElement;
    if(el && el.classList && el.classList.contains('card')) lastFocusedCard = el;
  }
});
</script>
</body>
</html>`);
});

// ---------------- API: Catalog ----------------
app.get('/api/catalog', async (req, res) => {
  try {
    const search = req.query.search || '';
    const page = parseInt(req.query.page, 10) || 1;

    const cacheKey = `catalog:${search}:${page}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    let url;
    if (search) {
      url = `${BASE_URL}/th/search?q=${encodeURIComponent(search)}` + (page > 1 ? `&page=${page}` : '');
    } else {
      url = page > 1 ? `${BASE_URL}/th/tags/all-movies/${page}` : `${BASE_URL}/th/tags/all-movies`;
    }

    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();

    // การ์ดในหน้า catalog: <div class="book-item">...<a href="/episodes/episode-1-...-id">ชื่อ</a>
    $('div.book-item').each((_, el) => {
      const a = $(el).find('h2 a[href*="/episodes/"]').first();
      const href = a.attr('href') || '';
      if (!href) return;
      const slug = href.replace(/^\/episodes\//, '').replace(/\/$/, '');
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const imgTag = $(el).find('img').first();
      let img = imgTag.attr('src') || '';
      if (img.startsWith('//')) img = 'https:' + img;
      if (img.startsWith('/')) img = BASE_URL + img;
      try { img = new URL(img).toString(); } catch(_) {}

      const title = a.text().trim() || imgTag.attr('alt') || slug;
      const hasDub = $(el).find('span').filter((_, s) => $(s).text().trim() === 'พากย์').length > 0;

      metas.push({
        slug,
        name: title,
        poster: img,
        lang: hasDub ? 'dub' : ''
      });
    });

    const hasNext = metas.length >= 12 || $('a[rel="next"]').length > 0;
    const result = { metas, page, hasNext };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ metas: [], page: 1, hasNext: false, error: e.message });
  }
});

// ---------------- API: Meta (รายการตอน) ----------------
app.get('/api/meta/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const cacheKey = `meta:${slug}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const pageUrl = `${BASE_URL}/th/episodes/${slug}`;
    const html = await fetchHtml(pageUrl);

    // ใน HTML หน้า episode จะมี __NEXT_DATA__ JSON ที่มี episodes[]
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    let episodes = [];

    if (m) {
      try {
        const nextData = JSON.parse(m[1]);
        // หา episodes ใน JSON
        const pageProps = nextData?.props?.pageProps || {};
        const book = pageProps.book || pageProps.bookInfo || pageProps.seriesInfo || pageProps;
        const epList = book?.episodes || book?.episodeList || book?.episode_list || [];

        if (Array.isArray(epList) && epList.length > 0) {
          episodes = epList.map((ep, i) => ({
            ep: String(ep.episode_number || ep.episodeNumber || ep.episode_no || ep.episode || (i + 1)),
            title: ep.title || ep.episode_title || ep.episodeTitle || `ตอนที่ ${i + 1}`,
            slug: slug // ใช้ slug เดียวกัน (ReelShort ใช้ URL เดียวต่อเรื่อง)
          }));
        }
      } catch(_) {}
    }

    // ถ้าไม่เจอใน __NEXT_DATA__ ลองหาจาก script อื่นๆ
    if (!episodes.length) {
      const allEps = html.match(/"episode_?number"\s*:\s*(\d+)/gi) || [];
      if (allEps.length > 0) {
        const nums = [...new Set(allEps.map(x => parseInt(x.match(/\d+/)[0], 10)))].sort((a,b)=>a-b);
        episodes = nums.map(n => ({ ep: String(n), title: `ตอนที่ ${n}`, slug }));
      }
    }

    const result = { episodes, total: episodes.length };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ episodes: [], total: 0, error: e.message });
  }
});

// ---------------- API: Stream ----------------
app.get('/api/stream/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const cacheKey = `stream:${slug}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const pageUrl = `${BASE_URL}/th/episodes/${slug}`;
    const html = await fetchHtml(pageUrl);

    let videoUrl = findM3u8(html);
    const result = {
      url: videoUrl,
      referer: pageUrl,
      error: videoUrl ? undefined : 'ไม่พบลิงก์ m3u8',
      html_len: html.length,
      htmlSample: videoUrl ? undefined : html.slice(0, 800)
    };
    if (videoUrl) setCache(cacheKey, result, 2 * 60 * 1000);
    res.json(result);
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// ---------------- Proxy ----------------
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/th/');
    if (!target) return res.status(400).send('missing url');
    const headers = {
      'User-Agent': UA, 'Referer': ref, 'Origin': BASE_URL,
      'Accept': '*/*', 'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8'
    };
    const r = await axios.get(target, {
      responseType: 'stream', headers, timeout: 30000, maxRedirects: 5, validateStatus: () => true
    });
    const ct = r.headers['content-type'] || '';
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
            return `URI="/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}"`;
          });
        }
        if (line.startsWith('#')) return line;
        const abs = new URL(line, base).toString();
        return `/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}`;
      };
      const rewritten = text.split('\n').map(rewrite).join('\n');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
      return res.send(rewritten);
    }
    res.setHeader('Content-Type', ct || 'video/mp2t');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    r.data.pipe(res);
  } catch (e) {
    res.status(500).send('proxy error: ' + e.message);
  }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`ReelShort TV running on http://localhost:${PORT}`));
