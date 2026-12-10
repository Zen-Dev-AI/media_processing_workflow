import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import {
  type SetAsideEventsResponse,
  SetAsideEventsResponseSchema,
} from '@repo/contracts/uploads';
import { expect, test } from '../fixtures/auth.fixture.js';
import {
  listJobs,
  sendSetAsideEvent,
  uploadFixture,
  waitForProcessedJob,
} from '../fixtures/uploads.js';
import { API_URL } from '../setup/env.js';

// Upload events set aside in the e2e stage's dead-letter queue: listing
// them, and moving them back for handling (add-processing-pipeline D11).
// SQS counts are approximate and lag new messages by a few seconds, so
// tests poll rather than read once.

/**
 * SQS needs a few seconds to count a new message, and a move took up to
 * about 30 s on the e2e stage.
 */
const QUEUE_SETTLE_TIMEOUT_MS = 90_000;

/** Time for a moved event to be received and handled by the API. */
const HANDLED_WAIT_MS = 5_000;

async function listSetAside(
  request: APIRequestContext,
): Promise<SetAsideEventsResponse> {
  const res = await request.get(`${API_URL}/ingestion/set-aside-events`);
  expect(res.status()).toBe(200);
  return SetAsideEventsResponseSchema.parse(await res.json());
}

/** Polls the listing until `check` holds; returns that listing. */
async function waitForListing(
  request: APIRequestContext,
  check: (listing: SetAsideEventsResponse) => boolean,
  timeout = QUEUE_SETTLE_TIMEOUT_MS,
): Promise<SetAsideEventsResponse> {
  let listing: SetAsideEventsResponse | undefined;
  await expect
    .poll(
      async () => {
        listing = await listSetAside(request);
        return check(listing);
      },
      {
        timeout,
        intervals: [1_000, 2_000],
      },
    )
    .toBe(true);
  return listing!;
}

const lists = (key: string) => (listing: SetAsideEventsResponse) =>
  listing.events.some((event) => event.uploadKey === key);

/** How long a sent event gets to be listed before it is sent again. */
const LISTED_TIMEOUT_MS = 30_000;

/**
 * Sends a set-aside event and waits until it is listed. SQS can still be
 * running a move it reported as finished (or not yet reported at all), and
 * that move takes an event sent meanwhile before it is ever listed; then
 * this waits for moves to end and sends again. Returns the listed key and
 * the listing that showed it.
 */
async function sendUntilListed(
  request: APIRequestContext,
  jobId: () => string,
): Promise<{ key: string; listing: SetAsideEventsResponse }> {
  let result: { key: string; listing: SetAsideEventsResponse } | undefined;
  await expect(async () => {
    await waitForListing(request, (l) => l.move?.status !== 'running');
    const key = await sendSetAsideEvent(jobId());
    const listing = await waitForListing(
      request,
      lists(key),
      LISTED_TIMEOUT_MS,
    );
    result = { key, listing };
  }).toPass({ timeout: 3 * QUEUE_SETTLE_TIMEOUT_MS });
  return result!;
}

const REDRIVE_URL = `${API_URL}/ingestion/set-aside-events/redrive`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Right after a move starts, SQS can still report the previous, finished
 * one. Waits (briefly) to see the new move running, so a caller does not
 * take the old status as "done" while the new move is still going and could
 * take the next test's event. A move too quick to be seen running has ended.
 */
async function seeMoveRunning(request: APIRequestContext): Promise<void> {
  for (let i = 0; i < 10; i++) {
    if ((await listSetAside(request)).move?.status === 'running') return;
    await sleep(1_000);
  }
}

/**
 * Moves everything back until the queue stays empty. SQS decides what a move
 * covers from its own approximate count when the move starts, so a move
 * started seconds after an event arrived can miss it (it completes with 0
 * moved); a user would move again, and so does this. A 409 means a move is
 * already running, which is waited for like any other.
 */
async function moveAllBack(
  request: APIRequestContext,
): Promise<SetAsideEventsResponse> {
  let last: SetAsideEventsResponse | undefined;
  await expect(async () => {
    const listing = await listSetAside(request);
    if (listing.count > 0 && listing.move?.status !== 'running') {
      const started = await request.post(REDRIVE_URL);
      expect([202, 409]).toContain(started.status());
      await seeMoveRunning(request);
    }
    await waitForListing(request, (l) => l.move?.status !== 'running');
    // Counts trail moves too: empty means empty twice, a few seconds apart.
    for (const wait of [3_000, 3_000]) {
      await sleep(wait);
      last = await listSetAside(request);
      expect(last.count).toBe(0);
    }
  }).toPass({ timeout: 2 * QUEUE_SETTLE_TIMEOUT_MS, intervals: [2_000] });
  return last!;
}

test.describe('Set-aside events', () => {
  // A test waits for its own move to finish, so the next one starts with
  // nothing set aside and no move that could take its event.
  test.describe.configure({ timeout: 6 * QUEUE_SETTLE_TIMEOUT_MS });

  // Each test starts with nothing set aside: an earlier run's leftovers are
  // moved back first (each one is handled and dropped, as no job exists).
  test.beforeEach(async ({ request }) => {
    await moveAllBack(request);
  });

  // One API test and one page test: each move takes SQS 15 to 30 s, so the
  // steps share their setup instead of each waiting for an empty queue.
  test('events are listed without being taken, moved back without a second job, and a second move while one runs gets 409', async ({
    request,
  }) => {
    const jobId = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    await waitForProcessedJob(request, jobId);
    // The job's own upload event, set aside as if it had failed.
    const { key, listing: first } = await sendUntilListed(request, () => jobId);
    expect(first.count).toBeGreaterThanOrEqual(1);
    expect(first.events.find((e) => e.uploadKey === key)).toMatchObject({
      uploadKey: key,
    });
    // Listing receives without taking: the event is still there to list
    // again. (SQS's approximate count can wobble between two reads, so the
    // check is the event, not an exact count.)
    await waitForListing(request, lists(key));

    const move = await request.post(REDRIVE_URL);
    const secondMove = await request.post(REDRIVE_URL);
    expect(move.status()).toBe(202);
    expect(secondMove.status()).toBe(409);

    const after = await moveAllBack(request);
    expect(after.move?.status).toBe('completed');
    await sleep(HANDLED_WAIT_MS);
    const jobs = await listJobs(request);
    expect(jobs.map((j) => j.id)).toEqual([jobId]);
    expect(jobs[0]?.status).toBe('awaiting_review');
  });

  test('the page says when nothing is set aside, then lists an event and moves it back', async ({
    page,
    request,
  }) => {
    const moveBack = page.getByRole('button', {
      name: 'Move back for handling',
    });
    const moveStatus = page.getByTestId('set-aside-move-status');
    const empty = page.getByTestId('set-aside-empty');

    // SQS's count trails the move that emptied the queue, and the page does
    // not poll with no move running: reload until it reads empty.
    await page.goto('/set-aside-events');
    await expect(async () => {
      await page.reload();
      await expect(empty).toHaveText('No upload events are set aside.', {
        timeout: 3_000,
      });
    }).toPass({ timeout: QUEUE_SETTLE_TIMEOUT_MS });
    await expect(moveBack).toHaveCount(0);

    const { key } = await sendUntilListed(request, randomUUID);
    // The page polls only while a move runs, and SQS's count can briefly
    // read 0 again: reload until the event is listed.
    await expect(async () => {
      await page.reload();
      await expect(page.getByTestId('set-aside-table')).toContainText(key, {
        timeout: 3_000,
      });
    }).toPass({ timeout: QUEUE_SETTLE_TIMEOUT_MS });
    await expect(page.getByTestId('set-aside-count')).toContainText('event');

    await moveBack.click();
    await expect(moveStatus).toContainText('Moving events back');
    // A move that started too soon after the event arrived can miss it (see
    // moveAllBack). A minute after the start the page shows that move's
    // result and offers the action again. The page stops polling when the
    // move ends, and SQS's count trails it, so what it shows then can be
    // stale: the user reloads, and moves again only if the event is still
    // there.
    await expect(async () => {
      if (await empty.isVisible()) return;
      if (!(await moveStatus.textContent())?.includes('Moving')) {
        await page.reload();
        await expect(moveStatus.or(empty)).toBeVisible();
        if (await empty.isVisible()) return;
        if (await moveBack.isEnabled()) await moveBack.click();
      }
      await expect(empty).toBeVisible({ timeout: 20_000 });
    }).toPass({ timeout: 3 * QUEUE_SETTLE_TIMEOUT_MS });
    await expect(moveBack).toHaveCount(0);
  });
});
