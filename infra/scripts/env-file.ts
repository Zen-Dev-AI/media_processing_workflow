/**
 * Updates `KEY=value` lines in a dotenv file's text. Keys already present
 * are replaced in place; missing keys are appended under a marker comment.
 * Comments, blank lines, unrelated keys and the file's line endings are kept.
 */
export function updateEnvContent(
  content: string,
  values: Readonly<Record<string, string>>,
  marker: string,
): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];
  // A trailing newline leaves an empty last element; add lines before it.
  const hadTrailingNewline = lines.at(-1) === '';
  if (hadTrailingNewline) lines.pop();

  const pending = new Map(Object.entries(values));
  const updated = lines.map((line) => {
    const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(
      line,
    )?.[1];
    if (key === undefined || !Object.hasOwn(values, key)) return line;
    pending.delete(key);
    return `${key}=${values[key]}`;
  });

  if (pending.size > 0) {
    if (updated.length > 0 && updated.at(-1) !== '') updated.push('');
    updated.push(`# ${marker}`);
    for (const [key, value] of pending) updated.push(`${key}=${value}`);
  }

  return updated.join(eol) + (updated.length > 0 ? eol : '');
}
