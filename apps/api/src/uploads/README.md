# `uploads/`

`POST /uploads` reserves a job ID and answers with a signed form. The browser posts the file straight to S3 with it, so file bytes never pass through the API. No job exists yet: [`ingestion/`](../ingestion/README.md) creates it when S3 reports the finished upload.

## Files

| File                              | What it does                                         |
| --------------------------------- | ---------------------------------------------------- |
| `uploads.controller.ts`           | `POST /uploads`, validated by the shared contract    |
| `uploads.service.ts`              | Picks the job ID and asks storage for a form         |
| `../storage/upload-storage.ts`    | The `UploadStorage` interface and its DI token       |
| `../storage/s3-upload-storage.ts` | The S3 version: signs forms, inspects finished files |

## Data flow

```text
browser --POST /uploads {filename, contentType, sizeBytes}--> api
browser <-- {jobId, upload: {url, fields}, expiresAt} ------- api
browser --POST fields, then file--> S3 ingest bucket, uploads/<jobId>
```

## Key code

### The signed form carries the limits

From `../storage/s3-upload-storage.ts`:

```ts
const { url, fields } = await createPresignedPost(this.s3, {
  Bucket: this.bucket,
  Key: uploadKey(input.jobId),
  Fields: {
    'Content-Type': input.contentType,
    [`x-amz-meta-${FILENAME_METADATA_KEY}`]: encodedFilename,
  },
  // Storage itself enforces these. The size is capped at what the client
  // declared, so it cannot declare a small file and send a large one.
  Conditions: [
    ['content-length-range', 1, input.sizeBytes],
    ['eq', '$Content-Type', input.contentType],
    ['eq', `$x-amz-meta-${FILENAME_METADATA_KEY}`, encodedFilename],
  ],
  Expires: UPLOAD_PERMISSION_TTL_SECONDS,
});
```

S3 checks these conditions itself. The upper size limit is the size the client declared, so declaring 1 KB and sending 500 MB fails at S3. A signed `PUT` URL can't limit the size, which is why this is a `POST` form.

## Not obvious from the code

- **The job ID is the idempotency key for everything after this.** It's in the object key, so the upload event carries it, and it becomes the workflow ID.
- **The API needs `s3:PutObject`** though it never uploads: S3 checks the permissions of whoever signed.
- **The filename is URL-encoded** in the object's metadata, because S3 metadata headers are ASCII only.
- **An abandoned form costs nothing.** There's no row to clean up, and S3 expires leftovers after a day.

## Try it

In `s3-upload-storage.ts`, replace `input.sizeBytes` in `content-length-range` with `500 * 1024 * 1024`. What could a client now do? Then run:

```bash
pnpm --filter @repo/api exec vitest run s3-upload-storage
```

<details><summary>What happens</summary>

One test fails, the one that says the form is limited to the declared size. A client could declare a small file and send 500 MB.

</details>

## Related

- The idea: [Upload and ingestion](../../../../concepts/04-upload-and-ingestion.md)
- The form in the browser: [`pages/_signed-in/jobs`](../../../web/src/pages/_signed-in/jobs/README.md)
