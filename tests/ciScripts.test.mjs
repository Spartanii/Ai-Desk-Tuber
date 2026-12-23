import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildTasks } from '../scripts/ci-run-checks.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HAS_WORKFLOWS = fs.existsSync(path.join(REPO_ROOT, '.github', 'workflows', 'pr-check.yml'));

function extractPrCheckClassifiers() {
  const yml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'pr-check.yml'), 'utf8');
  const matches = [...yml.matchAll(/script:\s*\|\n([\s\S]*?)\n\s*-\s+uses:/g)];
  assert.equal(matches.length, 2, 'Expected both packs and tests jobs in pr-check.yml to run the classifier');
  return matches.map((match) => {
    const lines = match[1].split('\n');
    const minIndent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
    return lines.map((l) => l.slice(minIndent)).join('\n');
  });
}

function extractPrCheckClassifier() {
  const [packsScript, testsScript] = extractPrCheckClassifiers();
  // Ensure classifier classification rules never drift between the two parallel jobs.
  const normalize = (s) =>
    s
      .replace(/core\.info\(`Docs\/meta-only PR [^`]+`\);/g, 'core.info(`Docs`);')
      .replace(/core\.info\(`Running [^`]+`\);/g, 'core.info(`Running`);');
  assert.equal(normalize(packsScript), normalize(testsScript), 'packs and tests classifier scripts must stay in sync');
  return testsScript;
}

async function runClassifier({ files, changedFiles, throwErr, hasPr = true }) {
  const script = extractPrCheckClassifier();
  const outputs = {};
  const logs = [];
  const core = {
    setOutput: (k, v) => {
      outputs[k] = v;
    },
    info: (m) => logs.push(m),
    warning: (m) => logs.push(`WARN: ${m}`),
  };
  const context = {
    repo: { owner: 'Misakago', repo: 'langcore-live2d-studio' },
    payload: hasPr ? { pull_request: { number: 1, changed_files: changedFiles ?? files?.length ?? 0 } } : {},
  };
  const github = {
    rest: { pulls: { listFiles: () => {} } },
    paginate: async () => {
      if (throwErr) throw new Error(throwErr);
      return files;
    },
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await new AsyncFunction('core', 'context', 'github', script)(core, context, github);
  return { outputs, logs };
}

test('pr-check classifier skips only pure docs/meta files and keeps runtime/tested docs active', { skip: !HAS_WORKFLOWS && 'workflow files omitted in single-pack archive' }, async () => {
  const pureDocs = await runClassifier({
    files: [
      { filename: '.agents/skills/nb3-live2d-studio/SKILL.md' },
      { filename: 'AGENTS.md' },
      { filename: 'CLAUDE.md' },
      { filename: '.github/CONTRIBUTING.md' },
      { filename: '.github/ISSUE_TEMPLATE/01-bug-report.yml' },
      { filename: 'docs/DEPLOYMENT.md' },
      { filename: 'docs/FAQ_REMAKE.en.md' },
      { filename: 'docs/README.en.md' },
      { filename: 'scripts/nb3-batch-split/README.md' },
      { filename: 'scripts/nb3-batch-split/README.en.md' },
    ],
  });
  assert.deepEqual(pureDocs.outputs, { docs_only: 'true', needs_python: 'false' });

  for (const requiredFile of [
    'docs/SOURCE_ZIP.txt',
    'docs/ASSETS_LICENSE.md',
    'docs/qq-group.png',
    'docs/nano-banana.svg',
    'docs/workshop/sample.jpg',
    'README.md',
    'README.en.md',
    'docs/README.ja.md',
    'docs/README.ko.md',
    'src/App.tsx',
  ]) {
    const res = await runClassifier({ files: [{ filename: requiredFile }] });
    assert.equal(res.outputs.docs_only, 'false', `${requiredFile} must not be classified as docs_only`);
    assert.equal(res.outputs.needs_python, 'false', `${requiredFile} should not require Python`);
  }
});

test('pr-check classifier checks previous_filename, Python triggers, and fails safe on API errors', { skip: !HAS_WORKFLOWS && 'workflow files omitted in single-pack archive' }, async () => {
  const renamed = await runClassifier({
    files: [{ filename: 'docs/moved.md', previous_filename: 'src/old.ts' }],
  });
  assert.deepEqual(renamed.outputs, { docs_only: 'false', needs_python: 'false' });

  for (const pyFile of [
    'scripts/nb3-batch-split/batch_split.py',
    'pyproject.toml',
    'uv.lock',
    '.python-version',
    'tests/batchSplit.test.mjs',
    '.github/workflows/pr-check.yml',
  ]) {
    const res = await runClassifier({ files: [{ filename: pyFile }] });
    assert.deepEqual(res.outputs, { docs_only: 'false', needs_python: 'true' }, pyFile);
  }

  const pyRenamed = await runClassifier({
    files: [{ filename: 'docs/note.md', previous_filename: 'scripts/nb3-batch-split/old.py' }],
  });
  assert.deepEqual(pyRenamed.outputs, { docs_only: 'false', needs_python: 'true' });

  const failedApi = await runClassifier({ throwErr: 'rate limited' });
  assert.deepEqual(failedApi.outputs, { docs_only: 'false', needs_python: 'true' });

  const truncated = await runClassifier({ files: [{ filename: 'docs/DEPLOYMENT.md' }], changedFiles: 2 });
  assert.deepEqual(truncated.outputs, { docs_only: 'false', needs_python: 'true' });

  const noPr = await runClassifier({ files: [], hasPr: false });
  assert.deepEqual(noPr.outputs, { docs_only: 'false', needs_python: 'true' });
});

test('workflows preserve required concurrency, job name, and deploy runtime assets', { skip: !HAS_WORKFLOWS && 'workflow files omitted in single-pack archive' }, () => {
  const prCheck = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'pr-check.yml'), 'utf8');
  assert.match(prCheck, /name:\s*Character pack integrity/);
  assert.match(prCheck, /name:\s*Unit tests/);
  assert.ok(!/^\s+needs:/m.test(prCheck), 'pr-check.yml parallel jobs must have zero needs:');
  assert.match(prCheck, /pull-requests:\s*read/);
  assert.match(prCheck, /ELECTRON_SKIP_BINARY_DOWNLOAD:\s*'1'/);
  assert.match(prCheck, /cancel-in-progress:\s*\$\{\{\s*github\.ref\s*!=\s*'refs\/heads\/main'\s*\}\}/);
  assert.match(prCheck, /ci-run-checks\.mjs --build-and-gates/);
  assert.match(prCheck, /pnpm run test:pet/);

  const prIssue = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'pr-requires-issue.yml'), 'utf8');
  assert.match(prIssue, /cancel-in-progress:\s*\$\{\{\s*github\.ref\s*!=\s*'refs\/heads\/main'\s*\}\}/);

  const deploy = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(deploy, /cancel-in-progress:\s*false/);
  assert.match(deploy, /ELECTRON_SKIP_BINARY_DOWNLOAD:\s*'1'/);
  assert.match(deploy, /release:\s*\n\s*types:\s*\[published\]/);
  assert.match(deploy, /workflow_dispatch:/);
  for (const bundled of ['docs/SOURCE_ZIP.txt', 'docs/ASSETS_LICENSE.md', 'docs/workshop', 'docs/qq-group.png', 'docs/nano-banana.svg', "'tests/**'", "'scripts/qa/**'", "'scripts/rigkit/**'", "'scripts/texture-viewer/**'"]) {
    assert.ok(!deploy.includes(bundled), `deploy.yml paths-ignore must not exclude ${bundled}`);
  }
});

test('ci-run-checks builds full PR, build-and-gates, and slim deploy task sets', () => {
  const prTasks = buildTasks({ deploy: false, testsDir: path.join(REPO_ROOT, 'tests') });
  assert.deepEqual(
    prTasks.map((t) => t.name),
    ['check:packs', 'tsc', 'vite-build', 'check-perf-budget', 'check-physics', 'tests'],
  );
  const gateTasks = buildTasks({ buildAndGates: true });
  assert.deepEqual(
    gateTasks.map((t) => t.name),
    ['check:packs', 'tsc', 'vite-build', 'check-perf-budget', 'check-physics'],
  );
  const deployTasks = buildTasks({ deploy: true });
  assert.deepEqual(
    deployTasks.map((t) => t.name),
    ['check:packs', 'tsc', 'vite-build'],
  );
  assert.throws(() => buildTasks({ deploy: true, buildAndGates: true }), /Cannot combine/);
});
