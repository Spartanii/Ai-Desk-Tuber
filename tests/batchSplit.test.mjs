import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_FILES = [
  path.join(ROOT_DIR, 'scripts', 'nb3-batch-split', 'test_batch_split.py'),
  path.join(ROOT_DIR, 'scripts', 'nb3-batch-split', 'test_rear_hair.py'),
];

function findPython3() {
  const candidates = [];
  if (existsSync(path.join(ROOT_DIR, '.venv'))) {
    const venvPython = path.join(
      ROOT_DIR,
      '.venv',
      process.platform === 'win32' ? 'Scripts' : 'bin',
      process.platform === 'win32' ? 'python.exe' : 'python'
    );
    candidates.push(
      { cmd: 'uv', prefixArgs: ['run', '--no-sync', 'python'] },
      { cmd: venvPython, prefixArgs: [] }
    );
  }
  candidates.push(
    { cmd: 'python3', prefixArgs: [] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'py', prefixArgs: ['-3'] },
    { cmd: 'uv', prefixArgs: ['run', '--no-project', '--offline', 'python'] }
  );
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    if (probe.status === 0 && /Python 3\./.test(`${probe.stdout}\n${probe.stderr}`)) {
      return candidate;
    }
  }
  return null;
}

test('nb3-batch-split Python unit tests pass', (t) => {
  const python = findPython3();
  if (!python) {
    t.skip('Python 3 not available in PATH');
    return;
  }
  for (const testFile of TEST_FILES) {
    const run = spawnSync(python.cmd, [...python.prefixArgs, '-B', testFile, '-v'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    assert.equal(
      run.status,
      0,
      `Python unit tests failed in ${path.basename(testFile)} (exit ${run.status}):\n${run.stdout}\n${run.stderr}`
    );
  }
});
