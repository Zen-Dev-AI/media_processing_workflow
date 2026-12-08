import {
  type CreateUploadResponse,
  CreateUploadResponseSchema,
} from '@repo/contracts/uploads';
import { api } from './client';

// Uploads go straight from the browser to object storage (design D5, D13):
// the API signs an upload form, then the file is posted to storage. The job
// appears in GET /jobs once storage reports the finished upload.

/** Asks the API for a signed upload form for `file`. */
export async function requestUpload(file: File): Promise<CreateUploadResponse> {
  const data = await api
    .post('uploads', {
      json: {
        filename: file.name,
        contentType: file.type,
        sizeBytes: file.size,
      },
    })
    .json();
  return CreateUploadResponseSchema.parse(data);
}

export const UPLOAD_FAILED_MESSAGE = 'Upload failed. Please try again.';

/**
 * Posts `file` to storage with the signed form. Plain `fetch`, not the API
 * client: the URL is absolute storage, not the API. Storage requires the
 * signed fields first and the file last.
 */
export async function uploadFile(
  upload: CreateUploadResponse['upload'],
  file: File,
): Promise<void> {
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) {
    form.append(name, value);
  }
  form.append('file', file);

  let response: Response;
  try {
    response = await fetch(upload.url, { method: 'POST', body: form });
  } catch {
    throw new Error(UPLOAD_FAILED_MESSAGE);
  }
  // Storage explains rejections (wrong type, too large, expired) in XML
  // meant for developers; the user gets one short message.
  if (!response.ok) {
    throw new Error(UPLOAD_FAILED_MESSAGE);
  }
}
