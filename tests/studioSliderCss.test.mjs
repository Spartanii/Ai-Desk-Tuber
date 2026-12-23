import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const INDEX_CSS_PATH = fileURLToPath(new URL('../src/index.css', import.meta.url));

/**
 * Extracts style rule blocks `{ selector, body }` from CSS text, recursively
 * descending into nested at-rules such as `@media` / `@supports` / `@layer`.
 */
function extractStyleRules(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];

  function parseBlock(source, start = 0, end = source.length) {
    let i = start;
    while (i < end) {
      while (i < end && /\s/.test(source[i])) i++;
      if (i >= end) break;

      const headerStart = i;
      let braceIdx = -1;
      let semiIdx = -1;
      let inQuote = null;

      while (i < end) {
        const ch = source[i];
        if (inQuote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inQuote) inQuote = null;
        } else if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (ch === '{') {
          braceIdx = i;
          break;
        } else if (ch === ';') {
          semiIdx = i;
          break;
        }
        i++;
      }

      if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) {
        i = semiIdx + 1;
        continue;
      }
      if (braceIdx === -1) break;

      const header = source.slice(headerStart, braceIdx).trim();
      let depth = 1;
      let j = braceIdx + 1;
      inQuote = null;
      while (j < end && depth > 0) {
        const ch = source[j];
        if (inQuote) {
          if (ch === '\\') {
            j += 2;
            continue;
          }
          if (ch === inQuote) inQuote = null;
        } else if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
        }
        j++;
      }

      const bodyStart = braceIdx + 1;
      const bodyEnd = j - 1;
      if (header.startsWith('@media') || header.startsWith('@supports') || header.startsWith('@layer')) {
        parseBlock(source, bodyStart, bodyEnd);
      } else if (!header.startsWith('@')) {
        rules.push({ selector: header, body: source.slice(bodyStart, bodyEnd) });
      }
      i = j;
    }
  }

  parseBlock(cleaned);
  return rules;
}

function findStudioSliderViolations(cssText) {
  const sliderRules = extractStyleRules(cssText).filter((rule) =>
    /\.studio-slider(?![a-zA-Z0-9_-])|\.studio-slider--/.test(rule.selector)
  );
  const violations = [];
  for (const rule of sliderRules) {
    if (/\bcontain\s*:\s*[^;]*\bpaint\b/i.test(rule.body)) {
      violations.push(`Forbidden "contain: paint" in selector "${rule.selector}"`);
    }
    if (/\bscaleX\s*\(/i.test(rule.body)) {
      violations.push(`Forbidden "scaleX(...)" in selector "${rule.selector}"`);
    }
  }
  return { sliderRules, violations };
}

test('src/index.css .studio-slider rules never use contain: paint or scaleX()', () => {
  const css = readFileSync(INDEX_CSS_PATH, 'utf8');
  const { sliderRules, violations } = findStudioSliderViolations(css);

  assert.ok(sliderRules.length > 0, 'Expected at least one .studio-slider rule in src/index.css');
  assert.deepEqual(violations, []);
});

test('studio slider CSS guard catches contain: paint and scaleX() including inside @media', () => {
  const badCss = `
    input[type="range"].studio-slider {
      contain: layout paint;
    }
    @media (pointer: coarse) {
      input[type="range"].studio-slider::-webkit-slider-runnable-track {
        transform: scaleX(0.5);
      }
    }
  `;
  const { violations } = findStudioSliderViolations(badCss);
  assert.equal(violations.length, 2);
  assert.match(violations[0], /contain: paint/);
  assert.match(violations[1], /scaleX/);
});
