import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  mergeOutputs,
  readOutputsFile,
  removeStack,
  writeOutputsFile,
} from '../../scripts/outputs-file.js';

const dev = { 'MediaIngestion-dev': { IngestBucketName: 'dev-ingest' } };
const e2e = { 'MediaIngestion-e2e': { IngestBucketName: 'e2e-ingest' } };

describe('outputs file', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'outputs-file-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads a missing file as no outputs', () => {
    expect(readOutputsFile(join(dir, 'missing.json'))).toEqual({});
  });

  it('writes JSON that reads back the same', () => {
    const path = join(dir, 'cdk-outputs.json');
    writeOutputsFile(path, { ...dev, ...e2e });

    expect(readOutputsFile(path)).toEqual({ ...dev, ...e2e });
    expect(readFileSync(path, 'utf8')).toMatch(/\n$/);
  });

  it('keeps other stages when a stage is deployed', () => {
    expect(mergeOutputs(e2e, dev)).toEqual({ ...e2e, ...dev });
  });

  it('replaces a redeployed stage with its new outputs', () => {
    const redeployed = { 'MediaIngestion-dev': { IngestBucketName: 'new' } };

    expect(mergeOutputs({ ...dev, ...e2e }, redeployed)).toEqual({
      ...e2e,
      ...redeployed,
    });
  });

  it('drops only the destroyed stage', () => {
    expect(removeStack({ ...dev, ...e2e }, 'MediaIngestion-dev')).toEqual(e2e);
  });
});
