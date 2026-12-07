// Builds the app the way it ships (AIF_PRELOAD unset, so the IPC preload) and fails if the
// preload or renderer output still contains anything from the mock preload (src/preload/mock).
// Tree shaking drops the mock API, but a top-level expression the bundler cannot prove free of
// side effects (for example `[...].join()`) stays in the bundle with its sample text.
//
//   npm run build:check
//
// The markers come from the mock sources, so new sample data is covered without editing this
// file: every string literal of 16 or more characters, and every top-level declaration name of
// 8 or more characters. Strings and names that also appear in the other sources under src/
// are left out, because those belong in the build.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const mockDir = resolve(root, 'src/preload/mock');
const outputDirs = ['out/preload', 'out/renderer'].map((dir) => resolve(root, dir));
const MIN_STRING_LENGTH = 16;
const MIN_NAME_LENGTH = 8;

/** Files under `dir`, recursively. */
function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** String literal texts and top-level declaration names of a TypeScript source file. */
function literalsAndNames(path) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  const strings = new Set();
  const names = new Set();
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      strings.add(node.text);
    }
    node.forEachChild(visit);
  };
  visit(source);
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      if (statement.name) names.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    }
  }
  return { strings, names };
}

function markers() {
  const isSource = (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path);
  const mockFiles = filesIn(mockDir).filter(isSource);
  const otherFiles = filesIn(resolve(root, 'src')).filter(
    (path) => isSource(path) && !path.startsWith(mockDir),
  );
  const shared = { strings: new Set(), names: new Set() };
  for (const path of otherFiles) {
    const { strings, names } = literalsAndNames(path);
    strings.forEach((text) => shared.strings.add(text));
    names.forEach((name) => shared.names.add(name));
  }
  const found = [];
  for (const path of mockFiles) {
    const { strings, names } = literalsAndNames(path);
    const file = relative(root, path);
    for (const text of strings) {
      if (text.trim().length >= MIN_STRING_LENGTH && !shared.strings.has(text)) {
        found.push({ file, kind: 'string', value: text });
      }
    }
    for (const name of names) {
      if (name.length >= MIN_NAME_LENGTH && !shared.names.has(name)) {
        found.push({ file, kind: 'name', value: name });
      }
    }
  }
  return found;
}

const env = { ...process.env };
delete env.AIF_PRELOAD;
const build = spawnSync('npx', ['electron-vite', 'build'], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (build.status !== 0) {
  console.error('The build failed.');
  process.exit(build.status ?? 1);
}

const list = markers();
if (list.length === 0) {
  console.error(`No markers found in ${relative(root, mockDir)}. The check would pass vacuously.`);
  process.exit(1);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const leaks = [];
for (const path of outputDirs.flatMap(filesIn)) {
  if (!/\.(c?js|mjs|html|css)$/.test(path)) continue;
  const output = readFileSync(path, 'utf8');
  for (const marker of list) {
    const hit =
      marker.kind === 'name'
        ? new RegExp(`\\b${escape(marker.value)}\\b`).test(output)
        : output.includes(marker.value);
    if (hit) leaks.push({ output: relative(root, path), ...marker });
  }
}

if (leaks.length > 0) {
  console.error(`\nThe default build contains mock preload code or sample data:`);
  for (const leak of leaks) {
    const value = leak.value.length > 60 ? `${leak.value.slice(0, 60)}...` : leak.value;
    console.error(`  ${leak.output}: ${leak.kind} from ${leak.file}: ${JSON.stringify(value)}`);
  }
  console.error(
    '\nMove top-level values of src/preload/mock into the functions that use them, so tree shaking can drop them.',
  );
  process.exit(1);
}
console.log(
  `\nNo mock preload code or sample data in out/preload or out/renderer (${list.length} markers checked).`,
);
