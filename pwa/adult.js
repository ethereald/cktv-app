'use strict';

// Historical CK TV provider endpoints. The gateway contacts these directly only
// when the configured site's adult API no longer exists.
const SOURCES = [
  ['zy91md', '91麻豆', 'https://91md.me/api.php/provide/vod'],
  ['lbzy', '乐播', 'https://lbapi9.com/api.php/provide/vod'],
  ['zy155', '155资源', 'https://155api.com/api.php/provide/vod'],
  ['aosika', '奥斯卡', 'https://aosikazy.com/api.php/provide/vod'],
  ['slzy', '森林资源', 'https://slapibf.com/api.php/provide/vod'],
  ['souav', 'SouAV', 'https://api.souavzy.vip/api.php/provide/vod'],
  ['naixx', '奶香香', 'https://naixxzy.com/api.php/provide/vod'],
  ['apilj', '辣椒资源', 'https://apilj.com/api.php/provide/vod'],
  ['jkun', 'JKUN', 'https://jkunzyapi.com/api.php/provide/vod'],
  ['fhapi9', '番号资源', 'https://fhapi9.com/api.php/provide/vod'],
  ['danaizi', '大奶子', 'https://apidanaizi.com/api.php/provide/vod'],
  ['thzy', '桃花资源', 'https://thzy1.me/api.php/provide/vod'],
  ['ckzy', 'CK伦理', 'https://ckzy.me/api.php/provide/vod'],
  ['shayu', '鲨鱼资源', 'https://shayuapi.com/api.php/provide/vod'],
  ['heitao', '黑桃短剧', 'https://zy.heitaodj.com/api.php/provide/vod'],
  ['yutu', '玉兔资源', 'https://apiyutu.com/api.php/provide/vod'],
];

const PREFIX = 'adult:';
const BLOCKED = /萝莉|蘿莉|幼女|未成年|小学生|小學生|幼幼|正太|幼童|童颜|童顏|loli/i;

function provider(key) {
  const found = SOURCES.find((source) => source[0] === key);
  if (!found) throw new Error('Unknown adult catalog source');
  return found;
}

function episodes(raw) {
  let best = [];
  let score = -1;
  for (const group of String(raw || '').split('$$$')) {
    const values = group.split('#').map((part) => part.split('$').pop().trim())
      .filter((url) => /^https?:\/\//i.test(url));
    const hls = values.filter((url) => /\.m3u8(?:[?#]|$)/i.test(url));
    const others = values.filter((url) => !/\.m3u8(?:[?#]|$)/i.test(url));
    const chosen = hls.length > others.length ? hls : others.length ? others : hls;
    const hlsCount = chosen === hls ? hls.length : 0;
    if (hlsCount > score || (hlsCount === score && chosen.length > best.length)) {
      best = chosen;
      score = hlsCount;
    }
  }
  return [...new Set(best)];
}

function item(raw, source) {
  if (!raw || BLOCKED.test([raw.vod_name, raw.type_name, raw.vod_class].join(' '))) return null;
  return {
    id: String(raw.vod_id || ''), title: String(raw.vod_name || ''),
    poster: String(raw.vod_pic || '').split('#')[0].trim().replace(/^\/\//, 'https://'),
    source: PREFIX + source[0], source_name: source[1],
    year: String(raw.vod_year || ''), remarks: String(raw.vod_remarks || ''),
    desc: String(raw.vod_content || '').replace(/<[^>]*>/g, ''),
    episodes: episodes(raw.vod_play_url),
  };
}

function createClient(fetchJson) {
  async function fetchProvider(source, params) {
    const url = new URL(source[2]);
    for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, String(value));
    const data = await fetchJson(url.toString());
    if (!data || !Array.isArray(data.list)) throw new Error('Adult provider returned an invalid response');
    return data;
  }

  async function categories(source) {
    const data = await fetchProvider(source, { ac: 'list' });
    if (!Array.isArray(data.class) || !data.class.length
        || data.class.some((category) => !category || category.type_id == null || !category.type_name)) {
      throw new Error('Adult provider returned no categories');
    }
    const blocked = new Set(data.class.filter((category) => BLOCKED.test(String(category.type_name || '')))
      .map((category) => String(category.type_id)));
    let size;
    do {
      size = blocked.size;
      for (const category of data.class) {
        if (blocked.has(String(category.type_pid))) blocked.add(String(category.type_id));
      }
    } while (blocked.size !== size);
    return data.class.filter((category) => !blocked.has(String(category.type_id)));
  }

  return {
    async list(key, type, page, query) {
      const source = provider(key);
      const current = Math.max(1, Number.parseInt(page, 10) || 1);
      const [data, allowed] = await Promise.all([
        fetchProvider(source, { ac: 'videolist', pg: current, t: type, wd: query }),
        categories(source),
      ]);
      const ids = new Set(allowed.map((category) => String(category.type_id)));
      if (type && !ids.has(String(type))) {
        throw new Error('Adult catalog category is unavailable');
      }
      return {
        list: data.list.filter((value) => value && ids.has(String(value.type_id)))
          .map((value) => item(value, source)).filter(Boolean),
        page: Number(data.page) || current, pagecount: Math.max(1, Number(data.pagecount) || 1),
        categories: allowed, sources: SOURCES.map(([key, name]) => ({ key, name })),
      };
    },
    async detail(sourceKey, id) {
      if (!id) throw new Error('Missing adult catalog item ID');
      const source = provider(sourceKey.slice(PREFIX.length));
      const [data, allowed] = await Promise.all([
        fetchProvider(source, { ac: 'videolist', ids: id }), categories(source),
      ]);
      if (!data.list[0] || !allowed.some((category) => String(category.type_id) === String(data.list[0].type_id))) {
        throw new Error('Adult catalog item is unavailable');
      }
      const result = item(data.list[0], source);
      if (!result) throw new Error('Adult catalog item is unavailable');
      return result;
    },
  };
}

module.exports = { createClient, PREFIX };
