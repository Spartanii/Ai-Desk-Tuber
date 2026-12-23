import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const captureScript = fileURLToPath(new URL('../scripts/qa/capture-motion.mjs', import.meta.url));
const script = fileURLToPath(new URL('../scripts/qa/check-physics.mjs', import.meta.url));
const run = (...args) => {
  const r = spawnSync(process.execPath, [script, '--json', ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, report: JSON.parse(r.stdout) };
};

let cachedRun;
const getBaseRun = () => (cachedRun ??= run());

test('check-physics --json reports every gate condition and exits with its verdict', () => {
  const { status, report } = getBaseRun();
  assert.equal(report.tool, 'check-physics');
  assert.deepEqual(report.config.rates, [30, 60, 120, 144, 240]);
  const kinds = new Set(report.checks.map((c) => c.id.split(':')[0]));
  assert.deepEqual([...kinds].sort(), ['amplitude', 'damping', 'freq', 'lead', 'stable30', 'trackerRms']);
  for (const c of report.checks) {
    assert.equal(typeof c.pass, 'boolean', c.id);
    assert.ok(c.value === null || Number.isFinite(c.value), c.id);
  }
  assert.ok(Object.keys(report.step.angleX).includes('ParamHairFront'));
  assert.deepEqual(report.failures, report.checks.filter((c) => !c.pass).map((c) => c.id));
  assert.equal(report.pass, report.newFailures.length === 0);
  assert.equal(status, report.pass ? 0 : 1);
  assert.ok(report.reference.breathsPerMin > 0);
});

test('check-physics is deterministic and --baseline turns known failures into a pass', () => {
  const a = getBaseRun();
  const dir = mkdtempSync(join(tmpdir(), 'qa-physics-'));
  try {
    const base = join(dir, 'base.json');
    writeFileSync(base, a.stdout);
    const c = run('--baseline', base);
    assert.equal(c.status, 0);
    assert.equal(c.report.pass, true);
    assert.deepEqual(c.report.known, a.report.failures);
    assert.deepEqual(c.report.newFailures, []);
    const { baseline: _b, known: _k, newFailures: _n, pass: _p, summary: cSummary, ...cCore } = c.report;
    const { baseline: _b2, known: _k2, newFailures: _n2, pass: _p2, summary: aSummary, ...aCore } = a.report;
    assert.deepEqual(cCore, aCore);
    assert.equal(cSummary.checks, aSummary.checks);
    assert.equal(cSummary.failed, aSummary.failed);
    assert.equal(cSummary.newFailures, 0);
    assert.equal(cSummary.known, a.report.failures.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capture-motion refuses a pack the app would replace with the default character', () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-capture-'));
  try {
    const dir = join(root, 'repo', 'src', 'characters', 'off');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pack.json'), JSON.stringify({ id: 'off', disabled: true }));
    for (const [pack, message] of [['missing', /unknown pack "missing"/], ['off', /pack "off" is disabled/]]) {
      const r = spawnSync(process.execPath, [captureScript, '--scenario', 'idle', '--pack', pack,
        '--repo', join(root, 'repo'), '--out', join(root, 'out')], { encoding: 'utf8' });
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
