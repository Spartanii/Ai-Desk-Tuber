import fs from 'node:fs';
import path from 'node:path';

function isWithinDir(parentAbs, childAbs) {
  const rel = path.relative(parentAbs, childAbs);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Resolve a "/"-, "./"- or bare relative path inside `baseDir`, or return null when it is empty,
 * contains a ".." segment, or escapes `baseDir` (including through a symlink).
 */
function resolveWithinDir(baseDir, rawPath) {
  const segments = String(rawPath).replaceAll('\\', '/').split('/');
  if (segments.includes('..')) return null;
  const kept = segments.filter((seg) => seg.length > 0 && seg !== '.');
  if (kept.length === 0) return null;
  const baseAbs = path.resolve(baseDir);
  const target = path.resolve(baseAbs, ...kept);
  if (!isWithinDir(baseAbs, target)) return null;
  if (fs.existsSync(target)) {
    try {
      if (!isWithinDir(fs.realpathSync(baseAbs), fs.realpathSync(target))) return null;
    } catch {
      return null;
    }
  }
  return target;
}

/**
 * Locate the file behind a rig part `src`, the way the app loads it.
 * A rig inside `publicDir` is bundled: `src` is a web-root URL ("/x", "./x" or "x" all mean public/x).
 * Any other rig is a package (?pkg= or local folder): `src` is relative to the rig file, a leading "/"
 * or a backslash is rejected, and a prefix before "parts/" is dropped (`./characters/<id>/parts/a.png` -> `parts/a.png`).
 * `kind` is 'remote' (http/https URL), 'unsafe' (empty, "..", "/" or "\\" in a package, or escaping its
 * base directory), 'missing', or 'local' with `filePath`.
 */
export function resolvePartFile({ rigFile, src, publicDir }) {
  const rawSrc = String(src || '');
  const cleanSrc = rawSrc.split(/[?#]/, 1)[0].trim();
  if (/[\u0000-\u001f\u007f]/.test(rawSrc)) return { kind: 'unsafe', cleanSrc };
  if (/^https?:\/\//i.test(cleanSrc)) return { kind: 'remote', cleanSrc };
  const rigDir = path.dirname(path.resolve(rigFile));
  let filePath;
  if (publicDir && (rigDir === path.resolve(publicDir) || isWithinDir(path.resolve(publicDir), rigDir))) {
    filePath = resolveWithinDir(publicDir, cleanSrc);
  } else {
    const rawTrimmed = rawSrc.trim();
    const rel = cleanSrc.replace(/^(?:\.\/)+/, '');
    const unsafe =
      cleanSrc.startsWith('/') ||
      rel.startsWith('/') ||
      rel.includes('\\') ||
      rel.includes(':') ||
      rawTrimmed.includes('\\') ||
      rawTrimmed.includes(':') ||
      rawTrimmed.split(/[\\/]/).includes('..') ||
      rel.split('/').includes('..');
    const partsIdx = rel.lastIndexOf('/parts/');
    filePath = unsafe ? null : resolveWithinDir(rigDir, partsIdx >= 0 ? rel.slice(partsIdx + 1) : rel);
  }
  if (!filePath) return { kind: 'unsafe', cleanSrc };
  if (!fs.existsSync(filePath)) return { kind: 'missing', cleanSrc, filePath };
  try {
    if (!fs.statSync(filePath).isFile()) return { kind: 'missing', cleanSrc, filePath };
  } catch {
    return { kind: 'missing', cleanSrc, filePath };
  }
  return { kind: 'local', cleanSrc, filePath };
}
