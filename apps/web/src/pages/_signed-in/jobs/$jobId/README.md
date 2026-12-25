# `jobs/$jobId/`

One job: its step graph, its outputs, and the review.

## Files

| File                          | What it does                                                     |
| ----------------------------- | ---------------------------------------------------------------- |
| `index.tsx`                   | Loads the job and lays out the page                              |
| `components/step-graph.tsx`   | The ten steps as a graph (React Flow); `step-node.tsx` draws one |
| `lib/graph.ts`                | Fixed node positions, and edges from the shared step graph       |
| `components/job-outputs.tsx`  | Chooses between the video players, the audio player and nothing  |
| `components/hls-player.tsx`   | Plays the HLS stream                                             |
| `lib/hls-auth.ts`             | Decides which player requests carry the token                    |
| `lib/stable-url.ts`           | Keeps a playing file's link from changing                        |
| `components/review-panel.tsx` | Approve, or reject with a note; `lib/review.ts` checks the note  |

## Data flow

```text
GET /jobs/:id --> summary, graph, thumbnail and preview links (signed)

hls.js --> master.m3u8, 360p/index.m3u8   from the API, with the token
       --> segments                       from S3, signed, without the token

Approve --> POST /jobs/:id/review --> 200: the answer goes straight into the cache
                                        202: "saving", until a live update brings the job
```

## Key code

### The token goes to the API only

From `lib/hls-auth.ts`:

```ts
if (!accessToken) return null;
const base = apiUrl.replace(/\/+$/, '');
return url.startsWith(`${base}/`) ? `Bearer ${accessToken}` : null;
```

S3 rejects a request with both a signature and an `Authorization` header, and the token shouldn't leave the API anyway. The slash after `base` matters: without it, `http://localhost:30010` would match `http://localhost:3001`.

### Keeping a link while it plays

From `lib/stable-url.ts`:

```ts
export function useStableUrl(url: string | null): string | null {
  const [kept, setKept] = useState(url);
  if (
    url !== kept &&
    (url === null || kept === null || !sameObject(kept, url))
  ) {
    setKept(url);
    return url;
  }
  return kept;
}
```

The API signs a new link on every refetch. A new `src` restarts a video from the beginning, so the page keeps the first link it got for each file.

## Not obvious from the code

- **The player refreshes the token before loading**, so it can't expire between the master and the rendition playlist.
- **Safari on iPhone shows a message instead of a stream.** Its built-in HLS player can't add the token.
- **The graph always has ten nodes.** A step that isn't needed is `skipped`, not missing.
- **Audio files show the current caption under the player.** Browsers draw captions only over a picture.
- **An empty rejection note is caught here and sends nothing.** The API and the workflow check again.

## Try it

In `lib/hls-auth.ts`, return the token for every URL. Which request fails first when you press play? Then run:

```bash
pnpm --filter @repo/web exec vitest run hls-auth
```

<details><summary>What happens</summary>

Three tests fail: the token now goes to signed S3 links and to look-alike hosts. In the browser the playlists load, and the first segment is refused.

</details>

## Related

- The idea: [Media delivery](../../../../../../../concepts/08-media-delivery.md)
- The server's half: [`apps/api/src/jobs`](../../../../../../api/src/jobs/README.md)
