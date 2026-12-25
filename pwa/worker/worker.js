// Cloudflare Worker version of the CKTV gateway (same routes as server.js):
// /api/*, /site/*, /img, /stream, /stream.m3u8. Deploy it, then put its URL in the app's Settings.
import huangguoCore from '../huangguo.js';
import adultCore from '../adult.js';
import catalogCore from '../catalog.js';

const { createClient: createHuangguo, MEDIA_PATH, IMAGE_PATH } = huangguoCore;
const { createClient: createAdult, PREFIX: ADULT_PREFIX } = adultCore;
const { createClient: createCatalog } = catalogCore;
const DEFAULT_BASE = '';
const DEFAULT_PASS = 'cknb666';
const UA = 'CKTV-Android/1.0';
const BROWSER_UA = 'Mozilla/5.0 (Linux; Android TV) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'X-CKTV-Base, X-CKTV-Pass, Range, Accept',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function normalizeBase(value) {
  let base = String(value || DEFAULT_BASE).trim().replace(/\/+$/, '');
  if (!base) return '';
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
  return base;
}

function isPrivateHost(host) {
  const h = host.toLowerCase();
  return h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')
    || /^(0|10|127)\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
    || h === '[::1]' || h.startsWith('[fc') || h.startsWith('[fd') || h.startsWith('[fe80');
}

function checkUrl(raw) {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol) || isPrivateHost(url.hostname)) throw new Error('Target not allowed');
  return url;
}

// Cookies are kept per request (a Worker has no persistent memory between requests).
class Session {
  constructor(base) { this.base = base; this.jar = new Map(); }
  async fetch(raw, init = {}) {
    let current = raw;
    for (let hop = 0; hop < 6; hop++) {
      const url = checkUrl(current);
      const same = url.origin === new URL(this.base).origin;
      const headers = { ...init.headers };
      if (same && this.jar.size) headers.Cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const response = await fetch(url, { method: init.method || 'GET', headers, body: init.body, redirect: 'manual' });
      if (same) {
        for (const entry of response.headers.getSetCookie()) {
          const [pair] = entry.split(';');
          const i = pair.indexOf('=');
          if (i > 0) this.jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
        }
      }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) { current = new URL(location, url).toString(); continue; }
      response.finalUrl = url.toString();
      return response;
    }
    throw new Error('Too many redirects');
  }
  async gate(password) {
    const status = await this.fetch(this.base + '/api/gate', { headers: { Accept: 'application/json', 'User-Agent': UA } });
    if (status.status === 404) return;
    if (!status.ok) throw new Error(`CK TV access check failed (HTTP ${status.status}).`);
    let gate = {};
    try { gate = JSON.parse(await status.text()); } catch (e) { throw new Error('CK TV returned an invalid response.'); }
    if (gate.foreign && !gate.open) {
      const auth = await this.fetch(this.base + '/api/gate', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': UA },
        body: JSON.stringify({ code: password }),
      });
      let result = {};
      try { result = JSON.parse(await auth.text()); } catch (e) { /* rejected below */ }
      if (!auth.ok || !result.open) {
        const error = new Error(auth.status === 429
          ? 'Too many password attempts. Try again later.'
          : 'CK TV rejected the access password. Check it in Settings.');
        error.status = auth.status === 429 ? 429 : 401;
        throw error;
      }
    }
  }
}

async function relay(request, url, upstreamPath) {
  const params = new URLSearchParams(url.search);
  params.delete('_base');
  if (upstreamPath === '/api/adult') {
    const action = params.get('action') || 'list';
    if (action !== 'list' && action !== 'search') return json(400, { error: 'Unknown adult catalog action' });
    return json(200, await adult.list(params.get('source') || 'zy91md', params.get('t'),
      params.get('page'), action === 'search' ? params.get('q') : ''));
  }
  const base = normalizeBase(request.headers.get('x-cktv-base') || url.searchParams.get('_base'));
  if (!base) return json(400, { error: 'Configure an optional legacy CK TV service for this feature.' });
  const password = request.headers.get('x-cktv-pass') || DEFAULT_PASS;
  const query = params.toString();
  const session = new Session(base);
  checkUrl(base);
  await session.gate(password);
  const upstream = await session.fetch(base + upstreamPath + (query ? '?' + query : ''), {
    headers: { Accept: request.headers.get('accept') || 'application/json', 'User-Agent': UA },
  });
  const headers = { ...CORS, 'Cache-Control': 'no-store' };
  const type = upstream.headers.get('content-type');
  if (type) headers['Content-Type'] = type;
  if (type && type.startsWith('image/')) headers['Cache-Control'] = 'public, max-age=86400';
  return new Response(upstream.body, { status: upstream.status, headers });
}

function proxiedUrl(target, base, origin) {
  const route = /\.m3u8(\?|$)/i.test(target) ? '/stream.m3u8' : '/stream';
  return `${origin}${route}?url=${encodeURIComponent(target)}&_base=${encodeURIComponent(base)}`;
}

function rewritePlaylist(text, playlistUrl, base, origin) {
  const resolve = (value) => proxiedUrl(new URL(value, playlistUrl).toString(), base, origin);
  return text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (m, v) => `URI="${resolve(v)}"`);
    return resolve(trimmed);
  }).join('\n');
}

const huangguo = createHuangguo({
  fetchText: async (target, options = {}) => {
    const response = await new Session(target).fetch(target, {
      method: options.method, body: options.body,
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,*/*', 'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(options.method === 'POST' ? { 'Content-Type': 'application/json', Origin: new URL(target).origin, Referer: new URL(target).origin + '/' } : {}) },
    });
    if (!response.ok) throw new Error(`AI黃果 returned HTTP ${response.status}`);
    return response.text();
  },
  fetchBytes: async (target) => {
    const response = await new Session(target).fetch(target, { headers: { 'User-Agent': BROWSER_UA, Accept: 'image/*,*/*' } });
    if (!response.ok) throw new Error(`AI黃果 image unavailable (HTTP ${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  },
});

const adult = createAdult(async (target) => {
  const response = await new Session(new URL(target).origin).fetch(target, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Adult provider returned HTTP ${response.status}`);
  return response.json();
});

const catalog = createCatalog(async (target, headers = {}, options = {}) => {
  const response = await new Session(new URL(target).origin).fetch(target, {
    method: options.method, body: options.body,
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json', ...headers,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (!response.ok) throw new Error(`Catalog provider returned HTTP ${response.status}`);
  return response.json();
});

async function catalogApi(url) {
  const p = url.searchParams;
  const page = Math.max(1, Number.parseInt(p.get('page'), 10) || 1);
  if (url.pathname === '/api/live') return json(200, catalog.live(p.get('id')));
  if (url.pathname === '/api/search') return json(200, await catalog.search(p.get('q')));
  if (url.pathname === '/api/detail') return json(200, await catalog.detail(p.get('source'), p.get('id')));
  if (url.pathname === '/api/catalog') return json(200, await catalog.catalog(p.get('engine'), page));
  const start = Math.max(0, Number.parseInt(p.get('start'), 10) || 0);
  return json(200, await catalog.douban(p.get('kind'), p.get('category'), p.get('type'), start, 20));
}

async function huangguoApi(url) {
  const param = (name) => url.searchParams.get(name) || '';
  if (url.pathname === IMAGE_PATH) {
    const { bytes, type } = await huangguo.image(param('url'));
    return new Response(bytes, { headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' } });
  }
  if (url.pathname === MEDIA_PATH) {
    const { url: playlist, origin, headers } = await huangguo.episodeSource(param('id'), param('ep'));
    const upstream = await new Session(origin).fetch(playlist, {
      headers: { 'User-Agent': BROWSER_UA, Referer: origin + '/', Origin: origin, Accept: '*/*', ...headers },
    });
    const text = await upstream.text();
    if (!upstream.ok || !text.trimStart().startsWith('#EXTM3U')) return json(502, { error: `AI黃果 playlist unavailable (HTTP ${upstream.status})` });
    return new Response(rewritePlaylist(text, upstream.finalUrl, origin, url.origin), {
      headers: { ...CORS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' },
    });
  }
  const action = param('action');
  if (action === 'list') return json(200, await huangguo.list(param('t'), param('page')));
  if (action === 'search') return json(200, await huangguo.search(param('q')));
  if (action === 'detail') return json(200, await huangguo.detail(param('id')));
  return json(400, { error: 'Unknown AI黃果 action' });
}

async function stream(request, url) {
  const target = url.searchParams.get('url');
  if (!target) return json(400, { error: 'Missing url' });
  const base = normalizeBase(url.searchParams.get('_base') || request.headers.get('x-cktv-base'));
  const origin = base || new URL(target).origin;
  const headers = { 'User-Agent': BROWSER_UA, Referer: origin + '/', Origin: origin, Accept: '*/*' };
  const range = request.headers.get('range');
  if (range) headers.Range = range;
  const session = new Session(origin);
  // Only legacy same-origin streams require the legacy gate cookie.
  if (base && new URL(target).origin === new URL(base).origin) {
    await session.gate(request.headers.get('x-cktv-pass') || DEFAULT_PASS);
  }
  const upstream = await session.fetch(target, { headers });
  const type = upstream.headers.get('content-type') || '';
  if (/mpegurl/i.test(type) || /\.m3u8(\?|$)/i.test(target)) {
    const text = await upstream.text();
    if (upstream.ok && text.trimStart().startsWith('#EXTM3U')) {
      return new Response(rewritePlaylist(text, upstream.finalUrl, base, url.origin), {
        headers: { ...CORS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' },
      });
    }
    return new Response(text, { status: upstream.status, headers: { ...CORS, 'Content-Type': type || 'text/plain' } });
  }
  const out = { ...CORS, 'Cache-Control': 'no-store' };
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

async function image(url) {
  const raw = url.searchParams.get('url') || '';
  const target = raw.startsWith('//') ? 'https:' + raw : raw;
  const host = new URL(target).hostname;
  const upstream = await new Session(new URL(target).origin).fetch(target, {
    headers: {
      'User-Agent': BROWSER_UA, Accept: 'image/*,*/*;q=0.8',
      ...(/doubanio\.com$/.test(host) ? { Referer: 'https://movie.douban.com/' } : {}),
    },
  });
  const type = upstream.headers.get('content-type') || '';
  if (upstream.status !== 200 || !type.startsWith('image/')) return json(502, { error: 'Image unavailable' });
  return new Response(upstream.body, { headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' } });
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, 'Access-Control-Max-Age': '86400' } });
    if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, { error: 'method not allowed' });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/huangguo' || url.pathname.startsWith('/api/huangguo/')) return await huangguoApi(url);
      if (url.pathname === '/api/detail' && (url.searchParams.get('source') || '').startsWith(ADULT_PREFIX)) {
        return json(200, await adult.detail(url.searchParams.get('source'), url.searchParams.get('id')));
      }
      if (url.pathname === '/api/search' || url.pathname === '/api/catalog' || url.pathname === '/api/douban/categories'
          || (url.pathname === '/api/live' && catalog.hasLive(url.searchParams.get('id')))
          || (url.pathname === '/api/detail' && catalog.hasSource(url.searchParams.get('source')))) {
        return await catalogApi(url);
      }
      if (url.pathname.startsWith('/api/')) return await relay(request, url, url.pathname);
      if (url.pathname.startsWith('/site/')) return await relay(request, url, url.pathname.slice(5));
      if (url.pathname === '/img') return await image(url);
      if (url.pathname === '/stream' || url.pathname === '/stream.m3u8') return await stream(request, url);
      return json(200, { ok: true, service: 'cktv-gateway' });
    } catch (error) {
      return json(error.status || 502, { error: error.message || 'Gateway error' });
    }
  },
};
