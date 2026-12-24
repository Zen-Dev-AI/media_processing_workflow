# 9. Security

Security here is a set of layers, each assuming the one before it might fail. This doc covers authentication and sessions, browser protections, rate limiting, least-privilege cloud access, and treating uploaded files as hostile input. It ends with the threat model and the known gaps.

## Authentication: short access tokens, rotating refresh tokens

```text
 web app (:3000)                                   api (:3001)
 POST /auth/sign-up | /auth/token  {email, pw} --> 201/200 {accessToken, expiresIn, user}
                                                   + Set-Cookie: __Secure-media-refresh
                                                     (HttpOnly, Secure, SameSite=Strict,
                                                      Path=/auth/token, 7 days)
 keeps accessToken in memory only

 GET /jobs, POST /uploads, GET /job-events, ...
   Authorization: Bearer <accessToken>     ----->  global guard: valid JWT + user exists, else 401

 on 401 (the token expires every 15 min):
 POST /auth/token/refresh  (cookie)        ----->  200 new accessToken + rotated cookie
                                                   (a reused cookie revokes the whole sign-in)
 sign out:
 POST /auth/token/revoke   (cookie)        ----->  204, sign-in revoked, cookie cleared
```

### Why bearer tokens for the API and a cookie only for refresh

| Credential    | Lifetime          | Where it lives                                               | If stolen                                                                              |
| ------------- | ----------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Access token  | 15 min            | JavaScript memory only: never `localStorage`, never a cookie | Usable until it expires. Not persisted, so it is gone on reload.                       |
| Refresh token | 7 days (absolute) | An `HttpOnly` cookie sent only to `/auth/token/*`            | Unreadable by scripts. A replay after the real owner has refreshed revokes the family. |

The reasoning (_authentication D2, D4_):

- **An access token in memory** cannot be read from storage by an injected script after the fact, and it disappears on reload. A reload stays signed in because the first signed-in page calls refresh, which uses the cookie.
- **The refresh token, the credential worth stealing**, is `HttpOnly` (no script can read it), `Secure`, `SameSite=Strict`, and scoped with `Path=/auth/token`, so it is never sent with `GET /jobs` or any other call. The `__Secure-` prefix makes browsers refuse it unless it was set over HTTPS. (The stricter `__Host-` prefix requires `Path=/`, which would send the cookie everywhere.)
- **Rejected:** both tokens in `localStorage` (any XSS steals a 7-day credential); a backend-for-frontend holding tokens server-side (the most secure SPA pattern, but it is a cookie session with extra steps, and this API also serves non-browser clients).

### Refresh-token rotation with reuse detection

Every refresh spends the presented token and issues its successor in the same **family** (one sign-in). If a spent token is presented again, someone has a copy, so the server revokes the entire family. Both the attacker and the real user are signed out, and the user signs in again.

```text
sign-in      -> T1 (family F)
refresh(T1)  -> T2          T1 spent
refresh(T2)  -> T3          T2 spent
refresh(T1)  -> 401 "Refresh token reused", family F revoked
refresh(T3)  -> 401 "Refresh token invalid"
```

The store (`DrizzleRefreshTokenStore`) does each once-only decision as a **single conditional `UPDATE ... RETURNING`**, so two concurrent refreshes with the same token cannot both succeed, even on different API instances. Tokens are stored as SHA-256 hashes, so a database leak does not leak sessions. The family's absolute lifetime (7 days from sign-in) caps how long a stolen token family can last however often it rotates.

A known side effect: two tabs refreshing at the exact same moment send the same cookie twice, and the second is treated as reuse. The web client makes refresh **single-flight** within a tab, so concurrent 401s share one call ([web `auth/`](../apps/web/src/auth/README.md)).

Across tabs the race remains, and the accepted outcome is that both tabs are sent to sign in (_authentication, Failure modes_).

### Secure by default

- **Every route requires a signed-in user** unless it is explicitly marked `@Public()` (health, sign-up, sign-in, refresh, revoke). A forgotten decorator then shows up as a 401 in tests, not as a silently public route (_authentication D6_).
- **Passwords** are hashed with scrypt. Lengths are 8–128 characters with no composition rules, following NIST SP 800-63B.
- **Sign-in does not reveal accounts.** It runs the password check even when the email is unknown (`PasswordHasher.verify(password, undefined)`), so response timing does not reveal which emails have accounts, and both failures return one message. Sign-up does reveal them: a taken email answers `409`. Hiding that would need a confirmation email, which this app does not send.
- **Emails are normalized** (trimmed, NFC, lower-cased) before the unique index, so `Ada@Example.com` and `ada@example.com` cannot be two accounts.
- **`JWT_SECRET` must be at least 32 bytes**, or env validation stops the API from starting.
- **The development user** (`DEV_USER_EMAIL`, `DEV_USER_PASSWORD`) is refused by env validation when `NODE_ENV=production`, and the seeder runs only when `NODE_ENV=development`. Two independent locks (_add-dev-user D2_).

## Browser protections

**CSRF.** The web app (`:3000`) and API (`:3001`) are different origins on the same site. `app.enableCsrfProtection({ trustedOrigins: [CORS_ORIGIN] })` refuses any browser `POST`, `PUT`, `PATCH` or `DELETE` whose `Sec-Fetch-Site` or `Origin` shows another origin, with 403. This protects the cookie-carrying refresh and revoke endpoints (the only ones a forged request could abuse) and also prevents login CSRF. Requests with no `Origin` (curl, scripts) pass, because another site cannot drive them. `SameSite=Strict` alone would not stop an attacker on a sibling subdomain or another localhost port (_authentication D5_).

**CORS** allows only `CORS_ORIGIN`. **Helmet** sets the standard security headers.

**Open redirects.** The sign-in page's `redirect` parameter accepts only in-app paths (starting with `/` and not `//`).

**Cache hygiene.** On sign-out the jobs query cache is cleared, so the next user of the same browser never sees the previous user's data flash.

## Rate limiting

Two throttler rules, with a global guard (_authentication D8_):

| Rule      | Limit                                    | Purpose                                  |
| --------- | ---------------------------------------- | ---------------------------------------- |
| `account` | 5 requests per 15 min per email and IP   | Password guessing on sign-in and sign-up |
| `default` | `THROTTLE_LIMIT` per minute per IP (600) | General abuse protection                 |

Both answer `429`.

**Whose IP?** On staging the API is called by the load balancer, so the connection's own address is the same for every visitor. The visitor's is in `X-Forwarded-For`, a header clients can also send themselves. CloudFront and then the load balancer each append the address they were called from, so the header reads `<anything the client sent>, visitor, CloudFront`. The API counts a fixed number of proxies back from the connection (`TRUSTED_PROXY_HOPS`, 2 on staging) and never looks at what the client sent. Locally there is no proxy, so it is 0 and the header is ignored (_ride-out-outages-and-fix-rate-limit-ips D7_).

This holds as long as requests come through this stage's CloudFront. The load balancer accepts connections from any CloudFront distribution, so someone could point their own at it and rewrite the header there. A secret header that CloudFront adds and the load balancer checks would close that; it is a known gap.

The counters are in process memory, so with several API instances each instance counts separately, and the effective limit multiplies. Staging runs one instance, so it is not a problem yet. A second one would need a shared store (Redis) or edge rate limiting (AWS WAF).

## Least-privilege IAM per app

Each app runs under its own IAM role, with every permission written out by hand rather than with CDK's `grant*` helpers, which grant broader wildcards (`s3:GetObject*`, `s3:List*`). The statements are pinned by template tests (`infra/test/`) and verified against real AWS by `pnpm infra:check-access` (_aws-environment D4, D9_).

| Role         | Statement                             | Actions                                                                                                     | Resource                    |
| ------------ | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------- |
| `ApiRole`    | `SignAndInspectUploads`               | `s3:PutObject`, `s3:GetObject`                                                                              | `ingest/uploads/*`          |
|              | `ReportMissingUploads`                | `s3:ListBucket` (only under `uploads/`)                                                                     | ingest bucket               |
|              | `ReceiveUploadEvents`                 | `sqs:ReceiveMessage`, `sqs:DeleteMessage`                                                                   | upload event queue          |
|              | `ReadJobOutputs`                      | `s3:GetObject`                                                                                              | `media/jobs/*/outputs/*`    |
|              | `InspectAndRedriveSetAsideEvents`     | `sqs:ReceiveMessage`, `DeleteMessage`, `GetQueueAttributes`, `StartMessageMoveTask`, `ListMessageMoveTasks` | dead-letter queue           |
|              | `ReturnSetAsideEvents`                | `sqs:SendMessage`                                                                                           | upload event queue          |
| `WorkerRole` | read and remove uploads               | `s3:GetObject`, `s3:DeleteObject`                                                                           | `ingest/uploads/*`          |
|              | write and read job files              | `s3:PutObject`, `s3:GetObject`                                                                              | `media/jobs/*`              |
|              | 404 instead of 403                    | `s3:ListBucket` under each prefix                                                                           | both buckets                |
|              | start, read and delete transcriptions | `transcribe:StartTranscriptionJob`, `GetTranscriptionJob`, `DeleteTranscriptionJob`                         | jobs named `<stack name>-*` |
|              | receive analysis events               | `sqs:ReceiveMessage`, `sqs:DeleteMessage`                                                                   | analysis events queue       |

What to notice:

- **The API can never read a source file**, only outputs. It can sign links to outputs, but no bug in the API can hand out a link to an original upload.
- **The API never writes the media bucket**, and the worker never signs uploads. Each app holds only what its code does.
- **The worker cannot delete from the media bucket.** A bug cannot erase sources or outputs.
- **Signing counts as acting.** A presigned URL is only valid while the signer may perform the action, which is why the API holds `s3:PutObject` on uploads although the browser does the upload.
- **`s3:ListBucket` decides 403 versus 404.** Without it, S3 answers a missing key with 403, which the code would treat as a retryable error instead of "missing". It is granted only under the needed prefix.
- **A redrive needs send permission on the destination.** `StartMessageMoveTask` runs as the caller. As a side effect, the API may now send to its own upload queue. That is acceptable because its consumer is idempotent, and the access check verifies that sending to the DLQ is still denied.

### No long-lived keys anywhere

Each app assumes its own role in code, with credentials chained from the developer's SSO sign-in ([`infra/`](../infra/README.md)).

Temporary credentials last an hour and refresh automatically. The role session name shows up in CloudTrail, so app calls can be told apart from the developer's own. On staging, `AWS_ROLE_ARN` is left unset and the default chain picks up the ECS task role, with the same statements and only a different trust principal (_aws-environment D6_). There are no access keys in `.env` files, ever.

### Resource hardening

Both buckets block all public access, require TLS (`enforceSSL`) and use S3-managed encryption. The queues use SQS-managed encryption. The upload queue accepts messages from `s3.amazonaws.com` only for the ingest bucket's ARN. Customer-managed KMS keys, access logs and alarms are production hardening that is out of scope for the dev stages.

## Treating uploads as hostile input

A media pipeline runs complex parsers (ffmpeg, ffprobe) on files from users. Historically, media parsers have been a rich source of vulnerabilities. Defenses here:

- **Storage enforces the upload policy:** only `audio/*` or `video/*`, at most the declared size, one fixed key, for 15 minutes ([Upload and ingestion](04-upload-and-ingestion.md#step-1-post-uploads-signs-a-narrow-permission)). The content type is only a claim, so probing decides what the file really is.
- **No shell.** ffprobe runs with `execFile` and ffmpeg with `spawn`, both with an argument array and never through a shell, so a URL or filename can never be interpreted as a command.
- **A format whitelist.** ffprobe and ffmpeg open only a fixed list of real audio and video containers (`-format_whitelist`, `apps/worker/src/probe/accepted-formats.ts`). HLS and DASH playlists and concat lists are not on it, because they name other files that ffmpeg would open. FFmpeg refuses them before reading what they name, so checking the format after the probe would be too late. The job fails at once as `UnsupportedMedia` (_harden-media-inputs-and-heartbeats D1, D2_).
- **A protocol whitelist.** ffprobe and the thumbnail read a signed URL with `-protocol_whitelist http,https,tcp,tls`; transcodes read a local copy with `file` only. This is a second layer: alone, it would still let a playlist make ffprobe fetch URLs, or make a transcode read local media files.
- **A pinned demuxer.** ffmpeg reads the source with `-f` set to the format ffprobe found, so a file is never parsed as a different format from the one probed (_harden-for-growth D3_).
- **Short reads through signed URLs; transcodes download.** ffprobe reads headers with HTTP range requests and the thumbnail seeks once, both well within the URL's 5 minutes. Transcodes can run for an hour, longer than a URL signed with the worker's temporary credentials is sure to work, so they download the source into the attempt's temp folder first. Each attempt writes only into its own temp folder, deleted afterwards.
- **Bounded resources.** Timeouts on every activity, a 60-second probe timeout with a 10 MiB output cap, and `TRANSCODE_CONCURRENCY` limits CPU per worker.
- **Filenames never touch keys or paths.** They travel as URL-encoded object metadata, so path traversal through a filename is impossible.
- **Errors are sanitized.** Job and step messages are one line, at most 500 characters, and never include stderr or stack traces.

In production, the next layer would be running the transcoder in a sandbox: a separate container with no network beyond S3, a read-only filesystem and a seccomp profile.

## Threat model summary

| Threat                         | Mitigation                                                                                     | Residual risk                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| XSS steals credentials         | Access token in memory (15 min); refresh token `HttpOnly` and path-scoped                      | An XSS can still act as the user while the page is open                         |
| Stolen refresh token           | Rotation with reuse detection; 7-day absolute limit; hashed at rest                            | Usable until the real user next refreshes                                       |
| CSRF                           | Origin and `Sec-Fetch-Site` checks on every write; `SameSite=Strict`                           | —                                                                               |
| Password guessing              | 5 attempts per 15 min per email and IP; scrypt                                                 | Counters are per instance                                                       |
| Oversized or wrong-type upload | Enforced by the S3 POST policy                                                                 | —                                                                               |
| Malicious media file           | No shell, format and protocol whitelists, timeouts, temp-dir isolation, non-retryable failures | ffmpeg itself runs unsandboxed on the worker                                    |
| A leaked signed link           | One object, one hour, output prefix only                                                       | Anyone with the link can view that output for up to an hour                     |
| An app bug misusing AWS        | Per-app roles with exact actions and prefixes; no delete on media; no long-lived keys          | —                                                                               |
| Insider sees all jobs          | —                                                                                              | **No authorization yet**: every signed-in user sees every job (single-user app) |

The last row is the biggest gap and is deliberate: the project is single-user. Adding tenants means an `owner_id` (or `team_id`) on `jobs`, filtering every query by it, checking it in the review and playlist routes, and filtering SSE events per user. The events are invalidations, so the stream itself leaks only job IDs. Still, a per-user filter in `JobEventStreams` would be needed.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Where do you keep tokens in a SPA, and why?</strong></summary>

The access token (15 min) in memory. The refresh token (7 days) in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie scoped to `/auth/token`. It rotates on every use, and reuse revokes the whole sign-in. `localStorage` would let any XSS read a long-lived credential.

</details>

<details>
<summary><strong>The API signs uploads but the browser uploads. Why does the API need s3:PutObject?</strong></summary>

S3 checks the **signer's** permissions when a presigned request is used. Signing counts as acting. The same reason gives the API `s3:GetObject` on outputs, and only on outputs, so it can never sign a link to a source file.

</details>

<details>
<summary><strong>Users upload arbitrary files that you feed to ffmpeg. What are the risks and defenses?</strong></summary>

Parser exploits, local file reads through crafted playlists, resource exhaustion and command injection. Defenses here: a whitelist of real media formats, so a playlist is refused before ffmpeg opens what it names; `execFile` and `spawn` without a shell; a protocol whitelist; timeouts and concurrency caps, per-attempt temp folders, filenames kept out of keys and paths, and sanitized error messages. The next layer is sandboxing the transcoder: its own container, no network beyond S3, and a read-only root filesystem.

</details>
