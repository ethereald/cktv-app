'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createClient } = require('../catalog');

test('Douban catalog preserves filters and maps metadata', async () => {
  let request;
  const client = createClient(async (url, headers) => {
    request = { url: new URL(url), headers };
    return { items: [{ id: '1', title: 'Title', pic: { normal: 'https://img.test/1' }, rating: { value: 8 } }] };
  });
  const result = await client.douban('tv', 'show', 'show_foreign', 20, 20);
  assert.equal(request.url.searchParams.get('category'), 'show');
  assert.equal(request.url.searchParams.get('type'), 'show_foreign');
  assert.equal(request.url.searchParams.get('start'), '20');
  assert.equal(request.headers.Referer, 'https://movie.douban.com/');
  assert.equal(result.list[0].poster, 'https://img.test/1');
  assert.equal(result.page, 2);
  assert.equal(result.hasMore, false);
});

test('catalog UI honors provider pagination and falls back for older gateways', async () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  let response = { list: [{ title: 'Title' }], hasMore: true };
  const context = { apiGet: async () => response, enc: encodeURIComponent };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const api = {'), source.indexOf('  search: (query) =>'))
    + '};\nthis.api = api;', context);
  assert.equal((await context.api.catalog('tv', 1, true, 'tv', 'tv')).hasMore, true);
  response = { list: Array(20).fill({ title: 'Title' }), hasMore: false };
  assert.equal((await context.api.catalog('tv', 1, true, 'tv', 'tv')).hasMore, false);
  delete response.hasMore;
  assert.equal((await context.api.catalog('tv', 1, true, 'tv', 'tv')).hasMore, true);
});

test('search combines providers and reports partial and total failures', async () => {
  const requests = [];
  const client = createClient(async (url) => {
    requests.push(new URL(url));
    if (url.includes('hongniu')) throw new Error('unavailable');
    return { code: 1, list: [{ vod_id: 1, vod_name: 'Title', vod_play_url: 'one$https://media.test/a.m3u8' }] };
  });
  const result = await client.search('example');
  assert.equal(result.results.length, 2);
  assert.equal(result.warnings.length, 1);
  assert.ok(requests.every((url) => url.searchParams.get('wd') === 'example'));
  assert.deepEqual(result.results[0].episodes, ['https://media.test/a.m3u8']);
  const failed = createClient(async () => { throw new Error('unavailable'); });
  await assert.rejects(failed.search('example'), /Search providers unavailable/);
});

test('detail resolves only configured provider and matching id', async () => {
  const client = createClient(async () => ({ code: 1, list: [{ vod_id: 9, vod_name: 'Title' }] }));
  assert.equal((await client.detail('bfzy', '9')).source, 'bfzy');
  await assert.rejects(client.detail('bfzy', '10'), /not found/);
  await assert.rejects(client.detail('unknown', '9'), /Unknown source/);
});

test('catalogs map pagination and exclude adult Bangumi entries', async () => {
  const client = createClient(async (url, headers, options) => {
    if (url.includes('bgm.tv')) {
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).filter.nsfw, false);
      return { total: 40, data: [{ id: 1, name: 'Allowed', nsfw: false }, { id: 2, name: 'Hidden', nsfw: true }] };
    }
    return { code: 0, data: { has_next: 1, list: [{ season_id: 3, title: 'Title', cover: 'https://img.test/3' }] } };
  });
  const bangumi = await client.catalog('bangumi', 1);
  assert.equal(bangumi.list.length, 1);
  assert.equal(bangumi.hasMore, true);
  const bilibili = await client.catalog('bilibili', 1);
  assert.equal(bilibili.list[0].id, '3');
  assert.equal(bilibili.hasMore, true);
});

test('live channels resolve independently while unknown channels remain legacy', () => {
  const client = createClient(() => { throw new Error('unexpected network request'); });
  const english = client.live('cgtn');
  const documentary = client.live('cgtn-doc');
  assert.equal(english.ok, true);
  assert.notEqual(english.urls[0], documentary.urls[0]);
  assert.equal(client.hasLive('cctv1'), false);
  assert.throws(() => client.live('cctv1'), /Unknown live channel/);
});

test('live view hides legacy-only channels until a legacy address is configured', () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const client = createClient(() => { throw new Error('unexpected network request'); });
  let groups;
  const context = {
    settings: { base: '' }, norm: (item) => item, S: { kind: 'live', liveGroup: 'news' },
    home: { filters: { replaceChildren() {}, querySelectorAll: () => [] } },
    filterRow: (label, options) => { groups = Array.from(options, (option) => option[1]); },
    loadLiveGroup() {},
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function liveChannels('), source.indexOf('function filterRow(')), context);
  vm.runInContext(source.slice(source.indexOf('function renderFilters('), source.indexOf('async function performSearch(')), context);
  const news = Array.from(context.liveChannels('news'));
  assert.equal(news.length, 6);
  assert.ok(news.every((item) => client.hasLive(item.id)));
  assert.equal(context.liveChannels('cctv').length, 0);
  assert.ok(context.liveChannels('platform').length > 0);
  context.renderFilters();
  assert.deepEqual(groups, ['news', 'platform']);
  context.settings.base = 'https://legacy.example';
  assert.equal(context.liveChannels('news').length, 8);
  assert.ok(context.liveChannels('cctv').length > 0);
  context.renderFilters();
  assert.deepEqual(groups, ['news', 'cctv', 'satellite', 'local', 'platform']);
});

test('settings clear the former default while retaining custom legacy services', () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const values = new Map([['cktv_base_url', 'https://tv.chuankangkk.top/']]);
  const context = {
    OLD_BASE: 'https://tv.chuankangkk.top', DEFAULT_PASS: 'pass',
    str: (value) => String(value || ''),
    localStorage: { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) },
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const settings = {'), source.indexOf('const enc =')) + '\nthis.settings = settings;', context);
  assert.equal(context.settings.base, '');
  context.settings.save('https://custom.example/', 'pass');
  assert.equal(context.settings.base, 'https://custom.example');
  context.settings.save('', 'pass');
  assert.equal(context.settings.base, '');
});

for (const implementation of ['server', 'worker']) {
  test(`${implementation} streams without requiring a legacy base`, async () => {
    const source = fs.readFileSync(require.resolve(implementation === 'server' ? '../server.js' : '../worker/worker.js'), 'utf8');
    let forwarded;
    const context = {
      URL, Response, BROWSER_UA: 'test',
      normalizeBase: () => '',
      Session: class {
        async gate() { throw new Error('unexpected legacy gate'); }
        async fetch(target, options) {
          forwarded = { target, options };
          return new Response(null, { status: 204 });
        }
      },
      clientContext: () => ({ base: '' }),
      assertPublicUrl: async (target) => new URL(target),
      ensureGate: async () => { throw new Error('unexpected legacy gate'); },
      safeFetch: async (target, options) => {
        forwarded = { target, options };
        return new Response(null, { status: 204 });
      },
    };
    vm.createContext(context);
    const end = implementation === 'server' ? '// Some providers' : 'async function image(';
    vm.runInContext(source.slice(source.indexOf('async function stream('), source.indexOf(end)), context);
    const url = new URL('https://gateway.test/stream?url=https%3A%2F%2Fmedia.test%2Fvideo');
    if (implementation === 'server') {
      const res = { writeHead(status) { this.status = status; }, end() {} };
      await context.stream({ headers: {} }, res, url);
      assert.equal(res.status, 204);
    } else {
      context.CORS = {};
      const response = await context.stream(new Request(url), url);
      assert.equal(response.status, 204);
    }
    assert.equal(forwarded.options.headers.Origin, 'https://media.test');
  });
}
