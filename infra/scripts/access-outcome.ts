/** What happened when a role attempted an action. */
export type Outcome = 'allowed' | 'denied' | 'not-found' | 'error';

interface AwsLikeError {
  name?: string;
  Code?: string;
  $metadata?: { httpStatusCode?: number };
}

const DENIED_NAMES = new Set(['AccessDenied', 'AccessDeniedException']);
const NOT_FOUND_NAMES = new Set(['NotFound', 'NoSuchKey']);

/**
 * Classifies an AWS SDK error. `allowedErrors` are errors that prove the
 * action itself was permitted, because IAM is evaluated first (for example
 * `ReceiptHandleIsInvalid` from DeleteMessage with a made-up handle).
 */
export function classifyError(
  err: unknown,
  allowedErrors: readonly string[] = [],
): Outcome {
  const e = (err ?? {}) as AwsLikeError;
  const name = e.name ?? e.Code ?? '';
  if (allowedErrors.includes(name)) return 'allowed';
  if (DENIED_NAMES.has(name)) return 'denied';
  if (NOT_FOUND_NAMES.has(name)) return 'not-found';
  // HEAD responses have no body, so the SDK only knows the status code.
  const status = e.$metadata?.httpStatusCode;
  if (status === 403) return 'denied';
  if (status === 404) return 'not-found';
  return 'error';
}

/** Classifies a plain HTTP response (signed POST, signed or anonymous GET). */
export function classifyStatus(status: number): Outcome {
  if (status >= 200 && status < 300) return 'allowed';
  if (status === 403) return 'denied';
  if (status === 404) return 'not-found';
  return 'error';
}

export interface CheckResult {
  role: string;
  action: string;
  expected: Outcome;
  actual: Outcome;
  detail: string;
}

export function passed(result: CheckResult): boolean {
  return result.expected === result.actual;
}

/** A plain-text table, one row per check. */
export function formatTable(results: readonly CheckResult[]): string {
  const rows = results.map((r) => [
    passed(r) ? 'PASS' : 'FAIL',
    r.role,
    r.action,
    r.expected,
    r.actual + (passed(r) || !r.detail ? '' : ` (${r.detail})`),
  ]);
  const header = ['', 'Role', 'Action', 'Expected', 'Actual'];
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => row[i]!.length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i]!))
      .join('  ')
      .trimEnd();
  return [
    line(header),
    line(widths.map((w) => '-'.repeat(w))),
    ...rows.map(line),
  ].join('\n');
}
