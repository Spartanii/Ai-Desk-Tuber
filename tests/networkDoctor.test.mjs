import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const doctor = require('../electron/networkDoctor.cjs');

function responseFor(status, data = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

test('network probes report 403 and 451 access denials as unreachable, not healthy', async () => {
  for (const status of [403, 451]) {
    const result = await doctor.probeEndpoint(
      async () => responseFor(status),
      'blocked',
      'https://example.invalid/'
    );
    assert.equal(result.ok, false, `HTTP ${status} must not be ok`);
    assert.equal(result.status, status);
    assert.match(result.note, /访问受限/);
  }
  for (const status of [200, 204, 401, 404]) {
    const result = await doctor.probeEndpoint(
      async () => responseFor(status),
      'reachable',
      'https://example.invalid/'
    );
    assert.equal(result.ok, true, `HTTP ${status} proves the endpoint answered`);
    assert.equal(result.note, `${result.latencyMs}ms`);
  }
});

test('exit IP lookup uses HTTPS and honors ipwho.is security flags', async () => {
  const requested = [];
  const info = await doctor.lookupExitIpInfo(async (url) => {
    requested.push(url);
    return responseFor(200, {
      success: true,
      ip: '203.0.113.8',
      country_code: 'jp',
      country: 'Japan',
      city: 'Tokyo',
      connection: { asn: 12345, isp: 'Example ISP' },
      security: { hosting: true, proxy: true, vpn: true },
    });
  });
  assert.deepEqual(requested, ['https://ipwho.is/']);
  assert.equal(info.ip, '203.0.113.8');
  assert.equal(info.countryCode, 'JP');
  assert.equal(info.asn, 'AS12345');
  assert.equal(info.isHosting, true);
  assert.equal(info.isProxy, true);
  assert.equal(info.source, 'ipwho.is');
});

test('exit IP lookup falls back to HTTPS ipapi.co when ipwho.is fails', async () => {
  const requested = [];
  const info = await doctor.lookupExitIpInfo(async (url) => {
    requested.push(url);
    if (url === 'https://ipwho.is/') return responseFor(200, { success: false });
    return responseFor(200, {
      ip: '198.51.100.20',
      country_code: 'US',
      country_name: 'United States',
      city: 'New York',
      org: 'Residential Fiber',
      asn: 'AS64500',
    });
  });
  assert.deepEqual(requested, ['https://ipwho.is/', 'https://ipapi.co/json/']);
  assert.equal(info.ip, '198.51.100.20');
  assert.equal(info.source, 'ipapi.co');
  assert.equal(info.isHosting, false);
});

test('network diagnosis marks a 403 Gemini probe as not reachable and keeps all lookups HTTPS', async () => {
  const requested = [];
  const report = await doctor.runNetworkDiagnostics(async (url) => {
    requested.push(url);
    if (url === 'https://ipwho.is/') {
      return responseFor(200, {
        success: true,
        ip: '203.0.113.9',
        country_code: 'US',
        country: 'United States',
        city: 'New York',
        connection: { asn: 64501, isp: 'Residential Fiber' },
      });
    }
    if (url.includes('generativelanguage.googleapis.com')) return responseFor(403);
    if (url.includes('accounts.google.com')) return responseFor(204);
    return responseFor(401);
  });
  assert.ok(requested.length >= 5);
  assert.equal(requested.every((url) => new URL(url).protocol === 'https:'), true);
  assert.equal(report.agyVerdictLevel, 'poor');
  assert.match(report.agyVerdictText, /无法连通/);
  const gemini = report.endpoints.find((item) => item.label.includes('Antigravity'));
  assert.equal(gemini.ok, false);
  assert.equal(gemini.status, 403);
});
