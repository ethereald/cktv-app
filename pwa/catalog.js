'use strict';

const { episodes } = require('./provider');

const SOURCES = [
  { key: 'bfzy', name: '暴风资源', url: 'https://bfzyapi.com/api.php/provide/vod' },
  { key: 'hongniu', name: '红牛资源', url: 'https://www.hongniuzy2.com/api.php/provide/vod' },
  { key: 'ffzy', name: '非凡资源', url: 'https://cj.ffzyapi.com/api.php/provide/vod' },
];
const LIVE = new Map([
  ['cgtn', 'https://english-livebkali.cgtn.com/live/encgtn.m3u8'],
  ['cgtn-doc', 'https://english-livebkali.cgtn.com/live/doccgtn.m3u8'],
  ['cgtn-ar', 'https://arabic-liveali.cgtn.com/hls/LSveq57bErWLinBnxosqjisZ220802LSTefTAS9zc9mpU08y3np9TH220802cd/playlist.m3u8'],
  ['cgtn-fr', 'https://francais-liveali.cgtn.com/hls/LSvev95OuFZtKLc6CeKEFYXj220802LSTeV6PO0Ut9r71Uq3k5goCA220802cd/playlist.m3u8'],
  ['cgtn-ru', 'https://russian-liveali.cgtn.com/hls/LSvexABhNipibK5KRuUkvHZ7220802LSTeze9o8tdFXMHsb1VosgoT220802cd/playlist.m3u8'],
  ['cgtn-es', 'https://espanol-liveali.cgtn.com/hls/LSveOGBaBw41Ea7ukkVAUdKQ220802LSTexu6xAuFH8VZNBLE1ZNEa220802cd/playlist.m3u8'],
]);

function media(raw, source) {
  return {
    id: String(raw.vod_id || ''), title: String(raw.vod_name || ''),
    poster: String(raw.vod_pic || '').split('#')[0].trim().replace(/^\/\//, 'https://'),
    source: source.key, source_name: source.name, year: String(raw.vod_year || ''),
    remarks: String(raw.vod_remarks || ''), desc: String(raw.vod_content || '').replace(/<[^>]*>/g, ''),
    episodes: episodes(raw.vod_play_url),
  };
}

function createClient(fetchJson) {
  async function provider(source, params) {
    const url = new URL(source.url);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const result = await fetchJson(url.toString());
    if (!result || Number(result.code) !== 1 || !Array.isArray(result.list)) {
      throw new Error(`${source.name} returned an invalid response`);
    }
    return result.list.map((item) => media(item, source)).filter((item) => item.id && item.title);
  }

  return {
    hasSource: (key) => SOURCES.some((source) => source.key === key),
    hasLive: (id) => LIVE.has(id),
    live(id) {
      if (!LIVE.has(id)) throw new Error('Unknown live channel');
      return { ok: true, urls: [LIVE.get(id)] };
    },
    async search(query) {
      if (!query || !query.trim()) throw new Error('Missing search query');
      const responses = await Promise.allSettled(SOURCES.map((source) =>
        provider(source, { ac: 'videolist', wd: query.trim() })));
      const results = [];
      const warnings = [];
      for (let i = 0; i < responses.length; i++) {
        const response = responses[i];
        if (response.status === 'fulfilled') results.push(...response.value);
        else warnings.push(`${SOURCES[i].name}: ${response.reason.message}`);
      }
      if (warnings.length === SOURCES.length) throw new Error(`Search providers unavailable: ${warnings.join('; ')}`);
      return { results, warnings };
    },
    async detail(key, id) {
      const source = SOURCES.find((entry) => entry.key === key);
      if (!source || !id) throw new Error('Unknown source or missing video ID');
      const list = await provider(source, { ac: 'videolist', ids: id });
      const result = list.find((item) => item.id === String(id));
      if (!result) throw new Error('Video not found at provider');
      return result;
    },
    async douban(kind, category, type, start, limit) {
      if (kind !== 'movie' && kind !== 'tv') throw new Error('Unknown catalog kind');
      const url = new URL(`https://m.douban.com/rexxar/api/v2/subject/recent_hot/${kind}`);
      url.search = new URLSearchParams({ category, type, start: String(start), limit: String(limit) }).toString();
      const data = await fetchJson(url.toString(), { Referer: 'https://movie.douban.com/' });
      if (!Array.isArray(data.items)) throw new Error('Douban returned an invalid catalog');
      return { list: data.items.map((item) => ({
        id: String(item.id || ''), title: String(item.title || ''),
        poster: String((item.pic || {}).normal || (item.pic || {}).large || ''),
        rate: String((item.rating || {}).value || ''), source: '',
      })), page: Math.floor(start / limit) + 1, hasMore: data.items.length >= limit };
    },
    async catalog(engine, page) {
      const limit = 20;
      if (engine === 'bangumi') {
        const data = await fetchJson(`https://api.bgm.tv/v0/search/subjects?limit=${limit}&offset=${(page - 1) * limit}`,
          {}, { method: 'POST', body: JSON.stringify({ keyword: '', sort: 'heat', filter: { type: [2], nsfw: false } }) });
        if (!Array.isArray(data.data)) throw new Error('Bangumi returned an invalid catalog');
        return { list: data.data.filter((item) => !item.nsfw).map((item) => ({
          id: String(item.id || ''), title: String(item.name_cn || item.name || ''),
          poster: String((item.images || {}).large || (item.images || {}).common || ''),
          rate: String((item.rating || {}).score || ''), source: '',
        })), page, hasMore: page * limit < Number(data.total || 0) };
      }
      if (engine !== 'bilibili') throw new Error('Unknown catalog engine');
      const data = await fetchJson(`https://api.bilibili.com/pgc/season/index/result?type=1&season_type=1&pagesize=${limit}&page=${page}`,
        { Referer: 'https://www.bilibili.com/' });
      if (data.code !== 0 || !data.data || !Array.isArray(data.data.list)) {
        throw new Error(`Bilibili catalog unavailable: ${data.message || 'invalid response'}`);
      }
      return { list: data.data.list.map((item) => ({
        id: String(item.season_id || item.media_id || ''), title: String(item.title || ''),
        poster: String(item.cover || ''), rate: String(item.score || ''), source: '',
      })), page, hasMore: !!data.data.has_next };
    },
  };
}

module.exports = { createClient };
