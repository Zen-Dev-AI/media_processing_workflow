import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Stack outputs keyed by stack name, then output name (cdk's format). */
export type OutputsFile = Record<string, Record<string, string>>;

export function readOutputsFile(path: string): OutputsFile {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as OutputsFile;
}

export function writeOutputsFile(path: string, outputs: OutputsFile): void {
  writeFileSync(path, `${JSON.stringify(outputs, null, 2)}\n`);
}

/**
 * `cdk deploy --outputs-file` writes only the stacks of that run. Merge them
 * into the existing file so it keeps every deployed stage (design.md D8).
 */
export function mergeOutputs(
  existing: OutputsFile,
  deployed: OutputsFile,
): OutputsFile {
  return { ...existing, ...deployed };
}

/** Drop a destroyed stack, keeping the other stages. */
export function removeStack(
  existing: OutputsFile,
  stackName: string,
): OutputsFile {
  const { [stackName]: _removed, ...rest } = existing;
  return rest;
}
