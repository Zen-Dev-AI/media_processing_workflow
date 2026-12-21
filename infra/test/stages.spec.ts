import {
  isLocalStageName,
  LOCAL_STAGE_NAMES,
  stagesToSynthesize,
} from '../lib/config/stages.js';

describe('stagesToSynthesize (add-staging-stage D1)', () => {
  it('synthesizes the local stages when no stage is named', () => {
    expect(stagesToSynthesize(undefined)).toEqual(['dev', 'e2e']);
  });

  it('synthesizes only the named stage', () => {
    expect(stagesToSynthesize('staging')).toEqual(['staging']);
    expect(stagesToSynthesize('dev')).toEqual(['dev']);
  });

  it.each(['prod', '', 42])('refuses %j', (value) => {
    expect(() => stagesToSynthesize(value)).toThrow(/Unknown stage/);
  });
});

describe('local stages', () => {
  it('are the stages whose apps run on the developer machine', () => {
    expect(LOCAL_STAGE_NAMES).toEqual(['dev', 'e2e']);
    expect(isLocalStageName('staging')).toBe(false);
  });
});
