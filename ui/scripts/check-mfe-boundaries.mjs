#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(scriptDir, '..');
const packagesDir = join(uiRoot, 'packages');

const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs)$/;
const IMPORT_RE =
  /(?:from\s+['"]|import\s*\(\s*['"]|import\s+['"]|require\s*\(\s*['"])(@zenvora\/mfe-[a-z0-9-]+)(?:\/[^'"]*)?['"]/g;

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, files);
    } else if (SOURCE_EXT.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

function stripCommentsPreservingLines(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

const packageEntries = readdirSync(packagesDir)
  .filter((name) => name.startsWith('mfe-'))
  .sort();

const violations = [];
let scannedFiles = 0;

for (const pkgDirName of packageEntries) {
  const pkgSrcDir = join(packagesDir, pkgDirName, 'src');
  try {
    if (!statSync(pkgSrcDir).isDirectory()) {
      continue;
    }
  } catch {
    continue;
  }

  const ownPkgName = `@zenvora/${pkgDirName}`;
  const files = walk(pkgSrcDir);
  scannedFiles += files.length;

  for (const file of files) {
    const raw = readFileSync(file, 'utf8');
    const stripped = stripCommentsPreservingLines(raw);
    const lines = stripped.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      IMPORT_RE.lastIndex = 0;
      let match;
      while ((match = IMPORT_RE.exec(line)) !== null) {
        const targetPkg = match[1];
        if (targetPkg !== ownPkgName) {
          violations.push({
            file: relative(uiRoot, file),
            line: i + 1,
            from: ownPkgName,
            to: targetPkg,
          });
        }
      }
    }
  }
}

if (violations.length > 0) {
  console.error(
    `MFE boundary violation(s) found (${violations.length}) across ${scannedFiles} file(s):`,
  );
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}: ${v.from} must not import sibling ${v.to}`);
  }
  console.error(
    'Move shared code into a non-MFE workspace package (e.g. @zenvora/metric-kit, @zenvora/design-system, @zenvora/shell).',
  );
  process.exit(1);
}

console.log(
  `MFE boundary check passed: 0 cross-MFE imports across ${packageEntries.length} mfe-* packages (${scannedFiles} files scanned).`,
);
