# 8. Media delivery

Processing is only half the job. The outputs have to reach a browser: a thumbnail, a preview, captions, and an adaptive stream. They must stay private, the bytes must not pass through the API, and it should work without a CDN for now. This doc explains signed URLs, how HLS works, and why the API rewrites playlists.

## The constraint: private files, public delivery

The media bucket is private. Public access is blocked, TLS is required, and only the worker may write. A browser can still fetch a single object with a **presigned GET URL**: a normal S3 URL with a signature, an expiry, and the signer's identity in the query string. Anyone holding the URL can read that one object until it expires, and nothing else.

```text
https://<bucket>.s3.<region>.amazonaws.com/jobs/<id>/outputs/thumbnail.jpg
  ?X-Amz-Algorithm=AWS4-HMAC-SHA256
  &X-Amz-Credential=<ApiRole session>/...
  &X-Amz-Expires=3600
  &X-Amz-Signature=...
```

`GET /jobs/:id` returns four kinds of output:

| Output    | What the page gets                                                         |
| --------- | -------------------------------------------------------------------------- |
| Thumbnail | A signed link, valid for an hour                                           |
| Preview   | A signed link and its content type (video, or audio only)                  |
| Captions  | A signed link and the language that was detected                           |
| HLS       | A path on the API, such as `/jobs/<id>/hls/master.m3u8`, not a signed link |

Each one is present **only if its step succeeded**. That is how the API knows the file exists without asking S3 ([Data model](03-data-model.md#no-job_outputs-table)).

Things to know about presigned URLs:

- **A signature is only as good as its signer.** S3 checks the signer's permissions when the URL is _used_, not when it is created. The API's role therefore needs `s3:GetObject` on `jobs/*/outputs/*`. That grant is what makes the links work, and the narrow prefix is what keeps source files unsignable ([Security](09-security.md#least-privilege-iam-per-app)).
- **Temporary credentials cap the lifetime.** A URL signed with role credentials stops working when those credentials expire, even if its own expiry is later.
- **Plain `<img>`, `<video>` and `<audio>` elements need no CORS** to load a signed URL. Only script-driven fetches, like the HLS player's, do.

## HLS in five minutes

HTTP Live Streaming splits a video into short segments (6 seconds here) at several qualities, plus text playlists that list them:

```text
master.m3u8                         (one per job, written by the hls_playlist step)
  #EXT-X-STREAM-INF:BANDWIDTH=928000,RESOLUTION=640x360
  360p/index.m3u8
  #EXT-X-STREAM-INF:BANDWIDTH=2928000,RESOLUTION=1280x720
  720p/index.m3u8

360p/index.m3u8                     (one per rendition, written by ffmpeg)
  #EXTM3U
  #EXT-X-TARGETDURATION:6
  #EXTINF:6.0,
  segment_00000.ts
  #EXTINF:6.0,
  segment_00001.ts
  ...
  #EXT-X-ENDLIST
```

The player downloads the master playlist, picks a rendition for the current bandwidth, downloads that rendition's playlist, then fetches segments in order, switching renditions as the network changes. Every URI in a playlist is resolved **relative to the playlist's own URL**.

Choices in how the worker produces it (_pipeline D5_):

- Key frames are forced every 6 seconds (`-force_key_frames expr:gte(t,n_forced*6)`), so segments line up across renditions and the player can switch at any segment boundary.
- `BANDWIDTH` is the video bitrate plus the audio bitrate. `RESOLUTION` is computed from the source's aspect ratio and the rendition height.
- The master playlist lists only the renditions that succeeded, and is written last, after the segments. A playlist never points at a missing file.

## The problem: signatures do not survive relative URLs

A presigned URL signs **one object key**. Sign the master playlist and give the player that link, and it fetches the master fine. Then it resolves `360p/index.m3u8` against the master's URL. The result has the right path but **no signature**, so S3 answers 403. The same happens one level down for every segment.

The options (_pipeline D7_):

| Option                                               | Verdict                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Make the bucket or prefix public                     | Rejected: outputs are private.                                                                                                        |
| Proxy segments through the API                       | Rejected: every video byte would pass through Node. That is the wrong load profile, and it is exactly what the upload design avoided. |
| Bake signed links into playlists when writing them   | Rejected: the links expire while the stored files stay.                                                                               |
| **The API serves the playlists, signing on the fly** | Picked: playlists are a few KB, and segment bytes still go straight from S3 to the browser.                                           |
| CloudFront signed cookies                            | Proposed, not built: one cookie authorizes a whole path, which is the clean solution once there is a CDN.                             |

## The design: the API rewrites rendition playlists

```text
 hls.js                                   API                                 S3 media bucket
   GET /jobs/<id>/hls/master.m3u8  ---->  check steps (hls_playlist ok)
     Authorization: Bearer ...            read master.m3u8 as stored  ---->   GetObject
                                   <----  unchanged (entries are relative)
   resolves 360p/index.m3u8 against the API URL
   GET /jobs/<id>/hls/360p/index.m3u8 --> check steps (hls_360p ok)
     Authorization: Bearer ...            read the rendition playlist  --->   GetObject
                                          replace each segment line with a signed link
                                   <----  Cache-Control: no-store
   GET https://<bucket>...segment_00000.ts?X-Amz-Signature=...  (no Authorization)  ---->  bytes
```

For each rendition playlist, the API replaces every segment line with a signed link and leaves tags and comments alone ([`jobs/`](../apps/api/src/jobs/README.md)).

Details that matter:

- **The master is served unchanged.** Its entries are relative (`360p/index.m3u8`), so they resolve to the API's rendition route. The API controls the URL layout, so no rewrite is needed at that level.
- **Signing is local.** A presigned URL is an HMAC computed in-process with the role's credentials, with no S3 round trip. Signing 200 segment lines costs microseconds each.
- **Strict input checks.** A segment line must be a bare file name. A stored playlist containing anything else (a path, a URL) is refused rather than signed. This is defense in depth against a tampered or unexpected file.
- **`Cache-Control: no-store`.** The body contains short-lived links, so it must not be cached.
- **404 from step records, not S3.** The routes answer 404 unless `hls_playlist` and the requested rendition succeeded. That check reads Postgres, so the API needs no `s3:ListBucket`.
- **Unknown and malformed job IDs both get 404**, so the API does not reveal which IDs are well-formed.

## The player: auth only where it belongs

hls.js fetches playlists and segments with XHR, so the web app can add a header per request. Playlists need the bearer token. Segments must **not** carry it: S3 rejects a request that has both a presigned query signature and an `Authorization` header (the e2e suite hit exactly this). So the header is added only for API URLs ([the job page](../apps/web/src/pages/_signed-in/jobs/$jobId/README.md)).

Before creating the player, the page makes sure the session has a fresh access token, because VOD playlists are fetched once at load. Because hls.js fetches segments with XHR, the media bucket has a CORS rule allowing `GET` and `HEAD` from the stage's web origin, with the `Range` header. The spike confirmed playback fails with `fragLoadError` without it.

Browsers without Media Source Extensions (older Safari on iOS) play HLS natively and cannot add the bearer header. The page shows "HLS playback is not supported in this browser" there. Signed cookies on a CDN would remove that limit.

## Tradeoffs accepted

- **Links expire after an hour.** A page left open longer shows broken media until reloaded, and a long VOD played past an hour stops. Reloading signs new links. CloudFront signed cookies remove both problems.
- **Every playlist request hits the API and Postgres.** That is a few KB and two indexed queries (the job, then its steps) per playlist, once per rendition switch, which is fine at this scale. With many viewers per job, a CDN with signed cookies would serve playlists from the edge.
- **Thumbnails are not cacheable by URL.** Every `GET /jobs/:id` signs fresh URLs, so the browser sees new URLs each time. The page keeps the first link it saw for each object (`useStableUrl`), because handing a media element a new `src` restarts playback. At scale, a CDN with a stable path is the real fix.

## With a CDN (proposed, not built)

Staging already has CloudFront, but only for the web app and the API. Media still comes straight from S3. The `serve-media-through-cloudfront` change proposes this:

```text
browser --> CloudFront (signed cookie for /jobs/<id>/outputs/*) --> S3 media (origin access control)
```

The API would issue one signed cookie per job page instead of signing every link. Playlists and segments would be cached at the edge, and the media bucket would accept reads only from CloudFront. The `OutputStorage` interface (`signReadUrl`, `readText`) is the seam where that change lands.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Why can't you just give the HLS player a signed URL to the master playlist?</strong></summary>

A signature covers one key. The player resolves relative URIs in the playlist against the playlist's URL and drops the query string, so every rendition and segment request is unsigned and gets 403. The API serves the playlists and rewrites each segment line into its own signed link. Bytes still come straight from S3. Long term: CloudFront signed cookies.

</details>

<details>
<summary><strong>Why must the player leave the bearer token off segment requests?</strong></summary>

S3 refuses a request that has both a signature in the URL and an `Authorization` header. The token would also be sent to a host that has no use for it.

</details>

<details>
<summary><strong>A viewer leaves the page open for two hours, then presses play. What happens?</strong></summary>

The segment links in the playlist have expired, so S3 answers `403`. Reloading fetches a new playlist with new links. Signed cookies on a CDN would remove the problem.

</details>
