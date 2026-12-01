'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function gateHarness(implementation, responses) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    const response = responses.shift();
    assert.ok(response, 'unexpected upstream request');
    return new Response(response.body, { status: response.status });
  };
  const context = { UA: 'test', Response };
  vm.createContext(context);
  if (implementation === 'server') {
    const source = fs.readFileSync(require.resolve('../server.js'), 'utf8');
    context.safeFetch = fetch;
    context.gated = new Set();
    context.httpError = (status, message) => Object.assign(new Error(message), { status });
    vm.runInContext(source.slice(source.indexOf('async function ensureGate('), source.indexOf('function sendJson(')), context);
    return { calls, gate: () => context.ensureGate('https://site.test', 'password') };
  }
  const source = fs.readFileSync(require.resolve('../worker/worker.js'), 'utf8');
  vm.runInContext(source.slice(source.indexOf('class Session {'), source.indexOf('async function relay(')) + '\nthis.Session = Session;', context);
  const session = new context.Session('https://site.test');
  session.fetch = fetch;
  return { calls, gate: () => session.gate('password') };
}

for (const implementation of ['server', 'worker']) {
  test(`${implementation}: missing gate allows requests without authentication`, async () => {
    const { gate, calls } = gateHarness(implementation, [{ status: 404, body: '<html>Not found</html>' }]);
    await gate();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://site.test/api/gate');
  });

  test(`${implementation}: existing gate authenticates when required`, async () => {
    const { gate, calls } = gateHarness(implementation, [
      { status: 200, body: '{"foreign":true,"open":false}' },
      { status: 200, body: '{"open":true}' },
    ]);
    await gate();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].method, 'POST');
    assert.deepEqual(JSON.parse(calls[1].body), { code: 'password' });
  });

  test(`${implementation}: gate failures do not bypass authentication`, async () => {
    for (const response of [
      { status: 503, body: '<html>Unavailable</html>' },
      { status: 200, body: '<html>Invalid</html>' },
    ]) {
      const { gate, calls } = gateHarness(implementation, [response]);
      await assert.rejects(gate());
      assert.equal(calls.length, 1);
    }
    const { gate } = gateHarness(implementation, [
      { status: 200, body: '{"foreign":true,"open":false}' },
      { status: 401, body: '{"open":false}' },
    ]);
    await assert.rejects(gate(), /rejected the access password/);
  });
}
