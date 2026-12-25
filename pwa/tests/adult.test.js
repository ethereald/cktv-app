'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createClient } = require('../adult');

const types = [
  { type_id: 1, type_name: 'Allowed', type_pid: 0 },
  { type_id: 2, type_name: '未成年', type_pid: 0 },
  { type_id: 3, type_name: 'Child category', type_pid: 2 },
];
const entries = [
  { vod_id: 42, vod_name: 'Example', type_id: 1, vod_play_url: 'one$https://media.test/1.m3u8#two$https://media.test/2.m3u8' },
  { vod_id: 43, vod_name: 'Blocked category', type_id: 3 },
  { vod_id: 44, vod_name: '未成年', type_id: 1 },
];

function harness() {
  const requests = [];
  const client = createClient(async (url) => {
    const parsed = new URL(url);
    requests.push(parsed);
    if (parsed.searchParams.get('ac') === 'list') return { list: [], class: types };
    if (parsed.searchParams.has('ids')) return { list: entries.filter((entry) => String(entry.vod_id) === parsed.searchParams.get('ids')) };
    return { list: entries, page: '2', pagecount: '5' };
  });
  return { client, requests };
}

test('opening the adult section requests all categories by default', async () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const { client } = harness();
  let request;
  const context = {
    S: {},
    enc: encodeURIComponent,
    renderFilters() {},
    loadCatalogPage(page) {
      request = context.api.adult(context.S.source, context.S.sub, page, '');
    },
    apiGet(path) {
      const url = new URL(path, 'https://gateway.test');
      assert.equal(url.searchParams.has('t'), false);
      return client.list(url.searchParams.get('source'), url.searchParams.get('t'), url.searchParams.get('page'), '');
    },
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const api = {'), source.indexOf('function posterSources(')) + '\nthis.api = api;', context);
  vm.runInContext(source.slice(source.indexOf('function defaultSub('), source.indexOf('function isDouban(')), context);
  context.beginCatalog('adult', '18+', false);
  const result = await request;
  assert.equal(result.list.length, 1);
  assert.equal(context.defaultSub('tv'), 'tv');
});

test('service worker updates the shell without deleting current offline data', async () => {
  const source = fs.readFileSync(require.resolve('../public/sw.js'), 'utf8');
  const listeners = {};
  const deleted = [];
  let installed = [];
  const context = {
    Request: class { constructor(url) { this.url = url; } },
    self: {
      addEventListener(name, callback) { listeners[name] = callback; },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: {
      open: async () => ({ addAll: async (requests) => { installed = requests; } }),
      keys: async () => ['cktv-v10-shell', 'cktv-v10-shell-v9', 'cktv-v10-shell-v10', 'cktv-v10-data', 'cktv-v10-images'],
      delete: async (key) => { deleted.push(key); },
    },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  let pending;
  listeners.install({ waitUntil(promise) { pending = promise; } });
  await pending;
  assert.ok(installed.some((request) => request.url === '/app.js'));
  listeners.activate({ waitUntil(promise) { pending = promise; } });
  await pending;
  assert.deepEqual(deleted, ['cktv-v10-shell', 'cktv-v10-shell-v9']);
});

test('catalog maps provider data and excludes prohibited categories and labels', async () => {
  const { client, requests } = harness();
  const result = await client.list('zy91md', '1', 2, 'query');
  assert.equal(result.page, 2);
  assert.equal(result.pagecount, 5);
  assert.deepEqual(result.categories.map((value) => value.type_id), [1]);
  assert.equal(result.list.length, 1);
  assert.equal(result.list[0].source, 'adult:zy91md');
  assert.deepEqual(result.list[0].episodes, ['https://media.test/1.m3u8', 'https://media.test/2.m3u8']);
  const request = requests.find((value) => value.searchParams.get('ac') === 'videolist');
  assert.equal(request.searchParams.get('wd'), 'query');
  assert.equal(request.searchParams.get('pg'), '2');
  assert.equal(request.searchParams.get('t'), '1');
});

test('detail respects category filtering and unknown sources cannot control fetch targets', async () => {
  const { client, requests } = harness();
  assert.equal((await client.detail('adult:zy91md', '42')).id, '42');
  await assert.rejects(client.detail('adult:zy91md', '43'), /unavailable/);
  await assert.rejects(client.list('unknown', '', 1, ''), /Unknown/);
  assert.ok(requests.every((url) => url.hostname === '91md.me'));
});

test('provider failures and missing categories are not treated as empty success', async () => {
  const client = createClient(async () => ({ list: [] }));
  await assert.rejects(client.list('zy91md', '', 1, ''), /no categories/);
  await assert.rejects(client.detail('adult:zy91md', ''), /Missing/);
});

test('non-JSON provider responses report a provider error', async () => {
  const client = createClient(async () => JSON.parse('<html>'));
  await assert.rejects(client.list('apilj', '', 1, ''), /Adult provider returned invalid JSON/);
});

test('unavailable sources are omitted and cannot be requested', async () => {
  const { client } = harness();
  const result = await client.list('zy91md', '', 1, '');
  assert.ok(result.sources.every((source) => source.key !== 'souav' && source.key !== 'fhapi9'));
  await assert.rejects(client.list('souav', '', 1, ''), /Unknown/);
  await assert.rejects(client.detail('adult:fhapi9', '42'), /Unknown/);
});

test('source selection keeps its scroll position while loading and after refresh', () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const filters = {
    rows: [],
    append(row) { this.rows.push(row); },
    replaceChildren() { this.rows = []; },
    querySelectorAll() { return this.rows; },
  };
  let requests = 0;
  const context = {
    S: { kind: 'adult', source: 'a', sub: '', page: 1,
      adultSources: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }],
      adultCategories: [{ type_id: 1, type_name: 'Category' }] },
    home: { filters }, toTraditional: (value) => value, str: String,
    h(tag, attrs, ...children) {
      return { attrs, children, scrollLeft: 0, dataset: { filter: attrs['data-filter'] },
        querySelector() { return this.children.find((child) => child.attrs && child.attrs.class === 'strip'); } };
    },
    loadSpecial() { requests++; },
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function filterRow('), source.indexOf('async function performSearch(')), context);
  context.renderFilters();
  filters.rows[0].querySelector('.strip').scrollLeft = 240;
  filters.rows[0].querySelector('.strip').children[0][1].attrs.onclick();
  assert.equal(context.S.source, 'b');
  assert.equal(requests, 1);
  assert.equal(context.S.adultCategories.length, 0);
  assert.equal(filters.rows[0].querySelector('.strip').scrollLeft, 240);
  assert.equal(filters.rows[0].querySelector('.strip').children[0][1].attrs.class, 'on');
  context.S.adultCategories = [{ type_id: 2, type_name: 'Another category' }];
  context.renderFilters();
  assert.equal(filters.rows[0].querySelector('.strip').scrollLeft, 240);
  filters.rows[1].querySelector('.strip').scrollLeft = 110;
  context.S.kind = 'movie';
  context.renderFilters();
  assert.equal(filters.rows[0].querySelector('.strip').scrollLeft, 0);
});

test('adult detail and playback do not search CK TV for alternatives', async () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const buttons = [];
  let searches = 0;
  let playerOptions;
  const selected = { id: '1', title: 'Title', poster: '', source: 'adult:lbzy',
    source_name: 'Provider', year: '', remarks: '', desc: '', episodes: [] };
  const detail = { ...selected, episodes: ['https://media.test/video.m3u8'] };
  const context = {
    h(tag, attrs, ...children) {
      const node = { attrs: attrs || {}, children, append(...values) { this.children.push(...values); },
        replaceChildren(...values) { this.children = values; }, remove() {} };
      if (tag === 'button') buttons.push(node);
      return node;
    },
    document: { body: { append() {} } },
    lib: { preferredSource: () => ({ ...selected, source: 'other' }), isFavorite: () => false,
      progress: () => null, addHistory() {} },
    api: {
      async detail() { return detail; },
      async search() { searches++; return []; },
    },
    setPoster() {}, pushView() {}, goBack() {}, toast() {},
    sourceLabel: (item) => item.source_name || item.source,
    identity: (item) => `${item.source}|${item.id}`,
    norm: (item) => item, str: (value) => String(value || ''), episodeUrl: (episode) => episode,
    titleKey: (title) => title.toLowerCase(), openPlayer: (options) => { playerOptions = options; },
    lastDetailRefresh: null,
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function openDetail('), source.indexOf('let lastDetailRefresh = null;')), context);
  context.openDetail(selected, false);
  await new Promise((resolve) => setImmediate(resolve));
  const play = buttons.find((button) => button.children.includes('立即播放'));
  assert.ok(play);
  play.attrs.onclick();
  assert.equal(searches, 0);
  assert.equal(playerOptions.searchOnFailure, false);
  assert.equal(playerOptions.candidates[0].item.source, 'adult:lbzy');
});

for (const implementation of ['server', 'worker']) {
  test(`${implementation} serves adult requests without contacting CK TV`, async () => {
    for (const action of ['list', 'search']) {
      const calls = [];
      const source = fs.readFileSync(require.resolve(implementation === 'server' ? '../server.js' : '../worker/worker.js'), 'utf8');
      const context = {
        URL, URLSearchParams, Response, UA: 'test', CORS: {},
        adult: { async list(...args) { calls.push(args); return { list: [] }; } },
      };
      vm.createContext(context);
      const url = new URL(`https://gateway.test/api/adult?action=${action}&source=lbzy&t=3&page=2&q=test`);
      if (implementation === 'server') {
        Object.assign(context, {
          clientContext: () => { throw new Error('CK TV must not be contacted'); },
          sendJson: (res, code, body) => { res.status = code; res.body = body; },
        });
        vm.runInContext(source.slice(source.indexOf('async function relay('), source.indexOf('function proxiedUrl(')), context);
        const res = {};
        await context.relay({ headers: {} }, res, url, '/api/adult');
        assert.equal(res.status, 200);
      } else {
        Object.assign(context, {
          normalizeBase: () => { throw new Error('CK TV must not be contacted'); },
          json: (code, body) => new Response(JSON.stringify(body), { status: code }),
        });
        vm.runInContext(source.slice(source.indexOf('async function relay('), source.indexOf('function proxiedUrl(')), context);
        const result = await context.relay(new Request(url), url, '/api/adult');
        assert.equal(result.status, 200);
      }
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0], ['lbzy', '3', '2', action === 'search' ? 'test' : '']);
    }
  });

  test(`${implementation} rejects unknown adult actions`, async () => {
    const source = fs.readFileSync(require.resolve(implementation === 'server' ? '../server.js' : '../worker/worker.js'), 'utf8');
    const context = {
      URLSearchParams, Response,
      adult: { async list() { throw new Error('unexpected provider call'); } },
      httpError: (status, message) => Object.assign(new Error(message), { status }),
      json: (status, body) => new Response(JSON.stringify(body), { status }),
    };
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('async function relay('), source.indexOf('function proxiedUrl(')), context);
    const url = new URL('https://gateway.test/api/adult?action=invalid');
    if (implementation === 'server') {
      await assert.rejects(context.relay({ headers: {} }, {}, url, '/api/adult'), { status: 400 });
    } else {
      const result = await context.relay(new Request(url), url, '/api/adult');
      assert.equal(result.status, 400);
    }
  });

  test(`${implementation} still enforces the CK TV gate for other routes`, async () => {
    const source = fs.readFileSync(require.resolve(implementation === 'server' ? '../server.js' : '../worker/worker.js'), 'utf8');
    const denied = Object.assign(new Error('gate denied'), { status: 401 });
    const context = {
      URLSearchParams, UA: 'test', DEFAULT_PASS: 'pass',
      clientContext: () => ({ base: 'https://site.test', password: 'pass' }),
      assertPublicUrl: async () => {}, ensureGate: async () => { throw denied; },
      normalizeBase: () => 'https://site.test', checkUrl() {},
      Session: class { async gate() { throw denied; } },
    };
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('async function relay('), source.indexOf('function proxiedUrl(')), context);
    const url = new URL('https://gateway.test/api/live');
    const operation = implementation === 'server'
      ? context.relay({ headers: {} }, {}, url, '/api/live')
      : context.relay(new Request(url), url, '/api/live');
    await assert.rejects(operation, { status: 401 });
  });
}
