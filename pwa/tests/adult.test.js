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
      keys: async () => ['cktv-v10-shell', 'cktv-v10-shell-v2', 'cktv-v10-data', 'cktv-v10-images'],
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
  assert.deepEqual(deleted, ['cktv-v10-shell']);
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

for (const implementation of ['server', 'worker']) {
  test(`${implementation} falls back only when the adult endpoint is missing`, async () => {
    for (const status of [200, 403, 404]) {
      let fallbackCalls = 0;
      const source = fs.readFileSync(require.resolve(implementation === 'server' ? '../server.js' : '../worker/worker.js'), 'utf8');
      const context = {
        URL, URLSearchParams, Response, UA: 'test', CORS: {},
        adult: { async list() { fallbackCalls++; return { list: [] }; } },
      };
      vm.createContext(context);
      if (implementation === 'server') {
        Object.assign(context, {
          clientContext: () => ({ base: 'https://site.test', password: 'pass' }),
          safeFetch: async () => new Response(null, { status }),
          assertPublicUrl: async () => {}, ensureGate: async () => {},
          sendJson: (res, code, body) => { res.status = code; res.body = body; },
        });
        vm.runInContext(source.slice(source.indexOf('async function relay('), source.indexOf('function proxiedUrl(')), context);
        const res = { writeHead(code) { this.status = code; }, end() {} };
        await context.relay({ headers: {} }, res, new URL('https://gateway.test/api/adult?action=list'), '/api/adult');
        assert.equal(res.status, status === 404 ? 200 : status);
      } else {
        Object.assign(context, {
          normalizeBase: () => 'https://site.test', DEFAULT_PASS: 'pass', checkUrl() {},
          Session: class {
            async gate() {}
            async fetch() { return new Response(null, { status }); }
          },
          json: (code, body) => new Response(JSON.stringify(body), { status: code }),
        });
        vm.runInContext(source.slice(source.indexOf('async function relay('), source.indexOf('function proxiedUrl(')), context);
        const request = new Request('https://gateway.test/api/adult?action=list');
        const result = await context.relay(request, new URL(request.url), '/api/adult');
        assert.equal(result.status, status === 404 ? 200 : status);
      }
      assert.equal(fallbackCalls, status === 404 ? 1 : 0);
    }
  });
}
