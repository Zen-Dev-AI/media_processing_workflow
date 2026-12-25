import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { session } from '~/auth/session';
import {
  getJob,
  JOBS_REFETCH_INTERVAL_MS,
  jobDetailRefetchInterval,
  jobsQueryOptions,
  JobNotFoundError,
  listJobs,
  reviewJob,
} from './jobs';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';

const JOB = {
  id: JOB_ID,
  status: 'running',
  errorMessage: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:02.000Z',
  startedAt: '2026-12-08T10:00:01.000Z',
  completedAt: null,
  source: { filename: 'clip.mp4', contentType: 'video/mp4', sizeBytes: 10 },
  metadata: null,
  review: null,
  steps: [
    {
      name: 'promote',
      status: 'succeeded',
      attempt: 1,
      progress: null,
      startedAt: '2026-12-08T10:00:01.000Z',
      completedAt: '2026-12-08T10:00:02.000Z',
      errorMessage: null,
    },
  ],
  outputs: {
    thumbnailUrl: null,
    preview: null,
    hlsMasterPath: null,
    captions: null,
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('jobDetailRefetchInterval', () => {
  it.each(['queued', 'running', 'awaiting_review', undefined] as const)(
    'polls every 2 s while the job is %s',
    (status) => {
      expect(jobDetailRefetchInterval(status, false)).toBe(
        JOBS_REFETCH_INTERVAL_MS,
      );
    },
  );

  it.each(['succeeded', 'failed', 'rejected'] as const)(
    'stops once the job is %s',
    (status) => {
      expect(jobDetailRefetchInterval(status, false)).toBe(false);
    },
  );

  it.each(['queued', 'running', 'awaiting_review', undefined] as const)(
    'does not poll a %s job while the event stream is open',
    (status) => {
      expect(jobDetailRefetchInterval(status, true)).toBe(false);
    },
  );
});

describe('jobsQueryOptions', () => {
  it('polls every 2 s only while the event stream is not open', () => {
    expect(jobsQueryOptions(false).refetchInterval).toBe(
      JOBS_REFETCH_INTERVAL_MS,
    );
    expect(jobsQueryOptions(true).refetchInterval).toBe(false);
  });
});

describe('jobsQueryOptions paging', () => {
  const page = (nextCursor: string | null) => ({ jobs: [], nextCursor });

  it('starts with no cursor and asks for the next page with nextCursor', () => {
    const options = jobsQueryOptions(true);
    expect(options.initialPageParam).toBeUndefined();
    expect(options.getNextPageParam(page(JOB_ID), [], undefined, [])).toBe(
      JOB_ID,
    );
  });

  it('stops after the last page', () => {
    expect(
      jobsQueryOptions(true).getNextPageParam(page(null), [], undefined, []),
    ).toBeUndefined();
  });
});

describe('listJobs', () => {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    session.start({
      accessToken: 'token',
      expiresIn: 900,
      user: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', email: 'a@b.c' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    session.clear();
  });

  it('asks for the first page without a cursor, and later ones with it', async () => {
    const { steps: _steps, outputs: _outputs, ...listed } = JOB;
    fetchMock.mockImplementation(async () =>
      json({ jobs: [listed], nextCursor: JOB_ID }),
    );

    expect(await listJobs()).toEqual({ jobs: [listed], nextCursor: JOB_ID });
    await listJobs(JOB_ID);

    const urls = fetchMock.mock.calls.map(([req]) => new URL(req.url));
    expect(urls[0]?.searchParams.has('cursor')).toBe(false);
    expect(urls[1]?.searchParams.get('cursor')).toBe(JOB_ID);
  });
});

describe('getJob', () => {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    session.start({
      accessToken: 'token',
      expiresIn: 900,
      user: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', email: 'a@b.c' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    session.clear();
  });

  it('parses the job with its steps and outputs', async () => {
    fetchMock.mockResolvedValue(json({ job: JOB }));

    const job = await getJob(JOB_ID);

    expect(job.steps[0]?.name).toBe('promote');
    expect(job.outputs.hlsMasterPath).toBeNull();
    const [request] = fetchMock.mock.calls[0] ?? [];
    expect(new URL(request?.url ?? '').pathname).toBe(`/jobs/${JOB_ID}`);
  });

  it('rejects a response that does not match the contract', async () => {
    fetchMock.mockResolvedValue(
      json({ job: { ...JOB, steps: [{ name: 'unknown' }] } }),
    );

    await expect(getJob(JOB_ID)).rejects.toThrow('Invalid input');
  });

  it('turns 404 into JobNotFoundError', async () => {
    fetchMock.mockResolvedValue(
      json(
        {
          statusCode: 404,
          message: 'Job not found',
          requestId: 'r',
          timestamp: '2026-12-08T10:00:00.000Z',
        },
        404,
      ),
    );

    await expect(getJob(JOB_ID)).rejects.toBeInstanceOf(JobNotFoundError);
  });
});

describe('reviewJob', () => {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>();

  beforeEach(() => vi.stubGlobal('fetch', fetchMock));

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it.each([
    [200, true],
    [202, false],
  ])('a %i means recorded: %s', async (status, recorded) => {
    fetchMock.mockResolvedValue(json({ job: JOB }, status));

    const answer = await reviewJob(JOB_ID, { decision: 'approve' });

    expect(answer).toMatchObject({ recorded, job: { id: JOB_ID } });
  });
});
