// Checks the docs against the code: `pnpm docs:check`.
//
// - A source snippet in a feature README sits under a line like
//   "From `run.ts`:" and matches that file, line by line, ignoring
//   indentation. A `// ...` line stands for skipped lines.
// - docs/ and concepts/ hold no source snippets. A short made-up example is
//   allowed in concepts/ when its fence says so: ```ts illustration
// - Relative links and their #anchors lead somewhere, and so does every
//   docs/*.md or concepts/*.md path named in code, comments or config.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Never checked: OpenSpec's records, tool folders and build output. */
const IGNORED =
  /(^|\/)(node_modules|cdk\.out|dist)\/|^(openspec|\.claude|\.agents)\//;
/** Commands, output and diagrams; every other language is source code. */
const NOT_SOURCE = new Set([
  '',
  'bash',
  'console',
  'http',
  'mermaid',
  'powershell',
  'text',
]);
const SKIPPED_LINES = /^(\/\/|--|#|\/\*) ?\.\.\.( ?\*\/)?$/;
/** This check and its tests name paths that don't exist. */
const SELF = /^scripts\/check-docs/;

/** The fenced blocks of a Markdown file, with the text line above each. */
export function fences(markdown) {
  const blocks = [];
  let above = '';
  let open = null;
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    const fence = /^\s*(`{3,})\s*(.*)$/.exec(line);
    if (open) {
      if (fence && fence[1].length >= open.ticks && !fence[2]) {
        blocks.push(open);
        open = null;
        above = '';
      } else {
        open.lines.push(line);
      }
    } else if (fence) {
      const [language = '', ...info] = fence[2].trim().split(/\s+/);
      open = {
        line: index + 1,
        ticks: fence[1].length,
        language,
        info,
        above,
        lines: [],
      };
    } else if (line.trim()) {
      above = line.trim();
    }
  }
  return blocks;
}

/** The first snippet line that isn't in the source, or null if all match. */
export function firstMismatch(snippet, source) {
  const code = source.split(/\r?\n/).map((l) => l.trim());
  const parts = [[]];
  for (const line of snippet.map((l) => l.trim())) {
    if (SKIPPED_LINES.test(line)) parts.push([]);
    else parts.at(-1).push(line);
  }
  let from = 0;
  for (const part of parts) {
    while (part[0] === '') part.shift();
    while (part.at(-1) === '') part.pop();
    if (part.length === 0) continue;
    let best = 0;
    let found = -1;
    for (let at = from; at < code.length && found < 0; at++) {
      let same = 0;
      while (same < part.length && code[at + same] === part[same]) same++;
      if (same === part.length) found = at;
      best = Math.max(best, same);
    }
    if (found < 0) return part[best];
    from = found + part.length;
  }
  return null;
}

/** GitHub's anchors for a file's headings. */
export function anchors(markdown) {
  const seen = new Map();
  const result = new Set();
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^#{1,6}\s+(.*?)\s*#*$/.exec(line);
    if (!heading) continue;
    const slug = heading[1]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    result.add(count ? `${slug}-${count}` : slug);
  }
  return result;
}

/** Problems in one Markdown file; `read` returns null for a missing file. */
export function checkMarkdown(file, markdown, read) {
  const problems = [];
  const report = (line, message) =>
    problems.push(`${file}${line ? `:${line}` : ''}: ${message}`);
  const dir = path.posix.dirname(file);
  const isFeatureReadme = /^(apps|packages|infra)\/(.*\/)?README\.md$/.test(
    file,
  );

  for (const block of fences(markdown)) {
    if (NOT_SOURCE.has(block.language)) continue;
    if (block.info.includes('illustration') && file.startsWith('concepts/')) {
      continue;
    }
    if (!isFeatureReadme) {
      report(block.line, 'source snippets belong in a feature README');
      continue;
    }
    const from = /From `([^`]+)`[^`]*:$/.exec(block.above);
    if (!from) {
      report(block.line, 'no "From `file`:" line above the snippet');
      continue;
    }
    const source = read(path.posix.join(dir, from[1]));
    if (source === null) {
      report(block.line, `${from[1]} doesn't exist`);
      continue;
    }
    const mismatch = firstMismatch(block.lines, source);
    if (mismatch !== null) {
      report(block.line, `not in ${from[1]}: ${mismatch}`);
    }
  }

  const prose = markdown
    .replace(/^\s*(`{3,})[\s\S]*?^\s*\1\s*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
  for (const [, target] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/i.test(target)) continue;
    const [to, anchor] = decodeURIComponent(target).split('#');
    const linked = to ? path.posix.join(dir, to) : file;
    const content = to ? read(linked) : markdown;
    if (content === null) {
      report(0, `broken link: ${target}`);
    } else if (anchor && /\.md$/.test(linked)) {
      if (!anchors(content).has(anchor))
        report(0, `no such heading: ${target}`);
    }
  }
  return problems;
}

/** Doc paths named in a file that lead nowhere. */
export function checkMentions(file, text, read) {
  const named = text.matchAll(/(?<![\w./-])((?:docs|concepts)\/[\w./-]+\.md)/g);
  return [...new Set([...named].map(([, name]) => name))]
    .filter((name) => read(name) === null)
    .map((name) => `${file}: names ${name}, which doesn't exist`);
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
    .split('\0')
    .filter((f) => f && !IGNORED.test(f) && existsSync(path.join(root, f)));
  const read = (file) => {
    const full = path.join(root, file);
    if (!existsSync(full)) return null;
    // A link to a folder is fine; it has no headings or lines to check.
    return statSync(full).isDirectory() ? '' : readFileSync(full, 'utf8');
  };

  const docs = files.filter((f) => f.endsWith('.md'));
  const problems = docs.flatMap((f) => checkMarkdown(f, read(f), read));
  const text = /\.(md|ts|tsx|mjs|json|ya?ml|sql|example)$|Dockerfile$/;
  for (const file of files) {
    if (!text.test(file) || SELF.test(file)) continue;
    problems.push(...checkMentions(file, read(file), read));
  }

  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} problem(s) in the docs`);
    process.exitCode = 1;
  } else {
    const snippets = docs
      .flatMap((f) => fences(read(f)))
      .filter((b) => !NOT_SOURCE.has(b.language)).length;
    console.log(`${docs.length} docs and ${snippets} snippets match the code`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
