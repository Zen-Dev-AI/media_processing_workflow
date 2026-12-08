import {
  type CheckResult,
  classifyError,
  classifyStatus,
  formatTable,
} from '../../scripts/access-outcome.js';

function awsError(name: string, httpStatusCode?: number) {
  return Object.assign(new Error(name), {
    name,
    $metadata: { httpStatusCode },
  });
}

describe('classifyError', () => {
  it.each([
    ['AccessDenied', 403],
    ['AccessDeniedException', 400],
  ])('treats %s as denied', (name, status) => {
    expect(classifyError(awsError(name, status))).toBe('denied');
  });

  it.each(['NotFound', 'NoSuchKey'])('treats %s as not found', (name) => {
    expect(classifyError(awsError(name, 404))).toBe('not-found');
  });

  it('falls back to the status code for bodiless HEAD errors', () => {
    expect(classifyError(awsError('Unknown', 403))).toBe('denied');
    expect(classifyError(awsError('Unknown', 404))).toBe('not-found');
  });

  it('counts errors that prove IAM allowed the action as allowed', () => {
    expect(
      classifyError(awsError('ReceiptHandleIsInvalid', 400), [
        'ReceiptHandleIsInvalid',
      ]),
    ).toBe('allowed');
    expect(classifyError(awsError('ReceiptHandleIsInvalid', 400))).toBe(
      'error',
    );
  });

  it('reports anything else as an error', () => {
    expect(classifyError(awsError('ExpiredToken', 400))).toBe('error');
    expect(classifyError(undefined)).toBe('error');
  });
});

describe('classifyStatus', () => {
  it.each([
    [200, 'allowed'],
    [204, 'allowed'],
    [403, 'denied'],
    [404, 'not-found'],
    [500, 'error'],
  ] as const)('%i -> %s', (status, outcome) => {
    expect(classifyStatus(status)).toBe(outcome);
  });
});

describe('formatTable', () => {
  it('marks each row and shows why a check failed', () => {
    const results: CheckResult[] = [
      {
        role: 'ApiRole',
        action: 'read media',
        expected: 'denied',
        actual: 'denied',
        detail: 'AccessDenied: no',
      },
      {
        role: 'WorkerRole',
        action: 'receive',
        expected: 'denied',
        actual: 'allowed',
        detail: '',
      },
      {
        role: 'ApiRole',
        action: 'HEAD missing',
        expected: 'not-found',
        actual: 'denied',
        detail: 'Forbidden',
      },
    ];

    expect(formatTable(results).split('\n')).toEqual([
      '      Role        Action        Expected   Actual',
      '----  ----------  ------------  ---------  ------------------',
      'PASS  ApiRole     read media    denied     denied',
      'FAIL  WorkerRole  receive       denied     allowed',
      'FAIL  ApiRole     HEAD missing  not-found  denied (Forbidden)',
    ]);
  });
});
