import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  anchors,
  checkMarkdown,
  checkMentions,
  firstMismatch,
} from './check-docs.mjs';

const SOURCE = `export function run(n: number) {
  if (n > 1) {
    return n;
  }

  return 1;
}
`;
const files = { 'apps/api/src/jobs/run.ts': SOURCE, 'docs/a.md': '# A b, c\n' };
const read = (file) => files[file] ?? null;
const readme = (body) =>
  checkMarkdown('apps/api/src/jobs/README.md', body, read);
const snippet = (code, above = 'From `run.ts`:') =>
  `${above}\n\n\`\`\`ts\n${code}\n\`\`\`\n`;

test('a matching snippet passes, whatever its indentation', () => {
  assert.deepEqual(readme(snippet('if (n > 1) {\n  return n;\n}')), []);
});

test('a changed line fails, and is named', () => {
  const [problem] = readme(snippet('if (n > 2) {\n  return n;'));
  assert.match(problem, /README\.md:3: not in run\.ts: if \(n > 2\) \{/);
});

test('"// ..." skips lines, but the order must hold', () => {
  const lines = ['return n;', '// ...', 'return 1;'];
  assert.equal(firstMismatch(lines, SOURCE), null);
  assert.equal(firstMismatch(lines.toReversed(), SOURCE), 'return n;');
});

test('lines left out without "// ..." fail', () => {
  assert.equal(firstMismatch(['return n;', 'return 1;'], SOURCE), 'return 1;');
});

test('a snippet needs an existing source file', () => {
  assert.match(readme(snippet('x', 'Like this:'))[0], /no "From/);
  assert.match(readme(snippet('x', 'From `gone.ts`:'))[0], /doesn't exist/);
});

test('docs and concepts hold no source, except a marked illustration', () => {
  const block = '```ts\nx\n```\n';
  assert.equal(checkMarkdown('docs/b.md', block, read).length, 1);
  assert.equal(checkMarkdown('concepts/b.md', block, read).length, 1);
  const marked = '```ts illustration\nx\n```\n';
  assert.equal(checkMarkdown('docs/b.md', marked, read).length, 1);
  assert.deepEqual(checkMarkdown('concepts/b.md', marked, read), []);
  assert.deepEqual(
    checkMarkdown('docs/b.md', '```bash\npnpm dev\n```\n', read),
    [],
  );
});

test('links and headings must exist', () => {
  assert.deepEqual(checkMarkdown('docs/b.md', '[a](./a.md#a-b-c)', read), []);
  assert.match(checkMarkdown('docs/b.md', '[a](c.md)', read)[0], /broken link/);
  assert.match(
    checkMarkdown('docs/b.md', '[a](a.md#z)', read)[0],
    /no such heading/,
  );
  assert.deepEqual(checkMarkdown('docs/b.md', '`[a](c.md)`', read), []);
});

test('anchors follow GitHub: punctuation goes, repeats are numbered', () => {
  assert.deepEqual(
    [...anchors('# Up: `a_b` (c)\n```\n# no\n```\n## X\n## X\n')],
    ['up-a_b-c', 'x', 'x-1'],
  );
});

test('a doc path named in code must exist', () => {
  assert.deepEqual(checkMentions('x.ts', '// see docs/a.md', read), []);
  assert.equal(checkMentions('x.ts', '// see docs/z.md).', read).length, 1);
});
