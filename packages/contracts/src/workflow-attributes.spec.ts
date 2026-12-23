import { describe, expect, it } from 'vitest';
// oxlint-disable-next-line import/default -- Vite's ?raw import has a default export the linter cannot see.
import compose from '../../../docker-compose.yml?raw';
// oxlint-disable-next-line import/default -- as above.
import source from './workflow-attributes.ts?raw';
import { SEARCH_ATTRIBUTE_REGISTRATIONS } from './workflow-attributes.js';

describe('job search attributes', () => {
  // Pinned: a rename needs a new registration on every namespace, and
  // anything added here must not be personal data.
  it('are exactly these names and types', () => {
    expect(
      SEARCH_ATTRIBUTE_REGISTRATIONS.map((a) => `${a.name}=${a.type}`),
    ).toEqual([
      'JobStatus=Keyword',
      'FailedStep=Keyword',
      'ReviewDecision=Keyword',
      'HasVideo=Bool',
      'SourceHeight=Int',
      'SourceDurationSeconds=Double',
    ]);
  });

  it('are the ones docker-compose.yml registers locally', () => {
    const registered = [...compose.matchAll(/--name (\w+) --type (\w+)/g)].map(
      ([, name, type]) => `${name}=${type}`,
    );

    expect(registered).toEqual(
      SEARCH_ATTRIBUTE_REGISTRATIONS.map((a) => `${a.name}=${a.type}`),
    );
  });

  it('import nothing, so workflow code can load them', () => {
    expect(source).not.toMatch(/^import /m);
  });

  it('are each checked with a query that uses the attribute', () => {
    expect(SEARCH_ATTRIBUTE_REGISTRATIONS.map((a) => a.probeQuery)).toEqual([
      "JobStatus = ''",
      "FailedStep = ''",
      "ReviewDecision = ''",
      'HasVideo = false',
      'SourceHeight = 0',
      'SourceDurationSeconds = 0.5',
    ]);
  });
});
