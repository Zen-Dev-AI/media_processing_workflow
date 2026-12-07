// PostToolUse hook: format a file Claude just wrote or edited with the repo's oxfmt.
// Reads the hook payload from stdin. Never blocks: any failure is ignored.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extname, join, relative, resolve, isAbsolute } from 'node:path';

const FORMATTABLE = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.css',
  '.md',
  '.yml',
  '.yaml',
  '.html',
]);

let input = '';
for await (const chunk of process.stdin) input += chunk;

try {
  const payload = JSON.parse(input);
  const filePath =
    payload.tool_input?.file_path ?? payload.tool_response?.filePath;
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  if (!filePath || !FORMATTABLE.has(extname(filePath).toLowerCase())) {
    process.exit(0);
  }
  const rel = relative(root, resolve(filePath));
  if (rel.startsWith('..') || isAbsolute(rel)) process.exit(0); // outside repo

  const bin = join(root, 'node_modules', 'oxfmt', 'bin', 'oxfmt');
  if (!existsSync(bin)) process.exit(0); // deps not installed yet

  spawnSync(
    process.execPath,
    [bin, '--write', '--no-error-on-unmatched-pattern', rel],
    { cwd: root, stdio: 'ignore', timeout: 20000 },
  );
} catch {
  // never block Claude on a formatting problem
}
process.exit(0);
