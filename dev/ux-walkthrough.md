# UX walkthrough

Findings from walking through the app locally (`pnpm dev`, the `dev` AWS stage, signed in as the development user). Each flow lists what works and what doesn't. Issues get an ID so they can be referenced from a fix or an OpenSpec change.

Status: `open` (found, not decided), `planned` (a change will fix it), `fixed`, `won't fix` (with the reason).

## Summary

| ID   | Flow   | Issue                                                             | Severity | Status |
| ---- | ------ | ----------------------------------------------------------------- | -------- | ------ |
| UX-1 | Upload | Success message stays after the job is already processed          | Low      | open   |
| UX-2 | Upload | List says "No jobs yet" until the upload event arrives            | Medium   | open   |
| UX-3 | Upload | No upload progress or cancel for large files                      | Medium   | open   |
| UX-4 | Upload | "awaiting review" rows have no call to action                     | Medium   | open   |
| UX-5 | Global | Template branding: "Starter" header, "Monorepo Starter" tab title | Low      | open   |
| UX-6 | Upload | Unstyled native file input, no drag-and-drop                      | Low      | open   |

Severity: **High** blocks or misleads the user; **Medium** slows them down or leaves them unsure what happened; **Low** is polish.

## Flows

### 1. Upload (2026-12-16)

Uploaded `test-fixtures/media/clip.mp4` (1 s, 320x240, 10 KB) from the Jobs page. From clicking Upload to the job showing `awaiting review` took about 2 seconds.

**Works well**

- Upload stays disabled until a valid file is chosen.
- A non-media file ("Only audio and video files are accepted") and a file over 500 MB ("Files must be 500 MB or smaller") are rejected inline, before anything is sent.
- The file picker is limited to `audio/*,video/*`.
- The job list updates live without a reload: the new row went `running` → `awaiting review` on its own, with the media summary (`0:01 · 320x240 · h264 / aac`).
- The file name links to the job page.

**Issues**

- **UX-1: the success message goes stale.** "Uploaded clip.mp4, processing will start shortly" stays on the form after the job has reached `awaiting review`. It only clears when another file is chosen. _Where:_ `apps/web/src/pages/_signed-in/jobs/components/upload-form.tsx`.
- **UX-2: the form and the list disagree for a moment.** Right after the upload, the form says it succeeded while the list says "No jobs yet". The job only appears once S3's event has come through SQS and the API has created it. That was too quick to notice here, but with a slow event the user sees an empty list after a successful upload. _Idea:_ a placeholder row ("clip.mp4: waiting to start") until the job appears.
- **UX-3: no upload progress or cancel.** Only "Uploading clip.mp4..." is shown, with no percentage and no way to cancel. Near the 500 MB limit that's minutes of a static line. The upload uses `fetch`, which can't report upload progress, so showing it needs `XMLHttpRequest` (`upload.onprogress`) and an abort. _Where:_ `apps/web/src/api/uploads.ts`, `upload-form.tsx`.
- **UX-4: "awaiting review" doesn't prompt you to act.** The status says a decision is needed, but the row offers nothing beyond the file-name link: no "Review" button, and only the file name is clickable, not the row.
- **UX-5: leftover template branding.** The header says "Starter" and the tab title is "Monorepo Starter".
- **UX-6: plain file input.** The browser's default "Choose File" control, with no drag-and-drop area.
