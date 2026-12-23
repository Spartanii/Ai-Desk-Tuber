# AGENTS.md

Workflow, PR issue-linking, and asset guidelines live in `.github/CONTRIBUTING.md`.

## Architecture & Packaging
- **Zero Cubism SDK**: WebGL2 rendering, spring-pendulum physics, rig parsing, lip-sync, and tracking are provided by `banana-live2d-player` (self-contained WebGL2/TypeScript with no character-specific branches).
- **Keep `.webp` valid**: `banana-live2d-player` (`parseRigManifest`) supports both `.png` and `.webp` textures; never ban `.webp` in scripts or tests.
- **Sync all 5 locales**: update `zh-CN`, `zh-TW`, `en`, `ja`, and `ko` together for UI copy in `src/i18n/`.
- **Source-ZIP self-containment** (`config/sourceArchive.ts` excludes `config/*.json`, `public/characters/`, and non-default `src/characters/*/pack.json`):
  - Put config imported by `scripts/` or `tests/` in `scripts/*.mjs`, not `config/*.json`.
  - New `scripts/*.mjs` and `tests/*.test.mjs` must pass in single-pack mode (use `os.tmpdir()` fixtures or skip gracefully when `public/characters/` is absent).

## Hosting & Assets
- **Cloudflare caching (`public/_headers`)**: keep `Cache-Control` off `/*` (security/permissions headers only) and keep `/downloads/*` on `must-revalidate`.
- **No silent 404s**: SPA routing (`config/wrangler.jsonc`) serves `index.html` instead of 404 for missing static paths; every referenced asset URL must exist in `dist/`.
- **No `StudioSlider` `scaleX` or `contain: paint`**: clips the hover/active thumb glow ring in `src/index.css`.
- **No Git LFS or `public/` texture atlasing/KTX2**: offline builds need real files on checkout, and source-ZIP parity requires standalone `public/model/rig.json` + `.png` parts.

## Deferred Tradeoffs (Revisit Only With Measurements)
- **Service Worker precaching**: cache-invalidation risk alongside Worker `_headers` and `?v=` busting.
- **103 Early Hints**: assets are dynamic content-hashed chunks or rig-driven part lists; premature hints risk stale preloads.
- **Async i18n splitting**: small locale bundles vs. flash-of-untranslated-text across synchronous controls.
- **MediaPipe idle prefetch**: multi-MB cost when face tracking is unused; load on demand from `public/mediapipe/`.
- **Static-frame or forced `DPR=1` benchmarks**: misrepresent live deformation, mipmap sampling, and Retina pixel cost.

## Checks
Run `pnpm run check:packs && pnpm test && pnpm run build` (plus `node scripts/check-perf-budget.mjs` for VRAM/dimension budget warnings; exits non-zero only on hard limits or broken textures).

Motion gate for PRs that change motion or rendering (scripts in `scripts/qa/`, usage in each file header):
- `node scripts/qa/check-physics.mjs` (Node only): fails on a >=5 % frequency/damping/amplitude shift between 60 and 144 Hz, instability at 30 Hz, or a channel moving before its driver. Run it with `--json > base.json` on the base commit, then with `--baseline base.json` on the branch.
- `node scripts/qa/capture-motion.mjs --scenario all --compare <branch checkout>` renders frame-exact A/B clips (Chrome via `CHROME_PATH` or auto-detect, ffmpeg on PATH). `node scripts/qa/review-motion.mjs --clip <clip.mp4>` builds a review bundle and asks `MOTION_REVIEW_CMD` (default `agy`) for a verdict when that CLI is installed.
