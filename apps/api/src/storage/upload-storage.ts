/** Inject with `@Inject(UPLOAD_STORAGE)`. */
export const UPLOAD_STORAGE = Symbol('UPLOAD_STORAGE');

export interface UploadPostInput {
  jobId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

/** A signed form that lets a browser post one file straight to storage. */
export interface UploadPost {
  url: string;
  /** Send these form fields first, then the file. */
  fields: Record<string, string>;
  expiresAt: Date;
}

/** What storage knows about a finished upload. */
export interface UploadedObject {
  sizeBytes: number;
  contentType: string;
  originalFilename: string;
}

/**
 * The landing bucket as the API sees it (design D3): sign uploads into it and
 * look at finished ones. The API never reads or moves media files.
 */
export interface UploadStorage {
  /** Signs an upload into `uploads/<jobId>`, limited to the given type and size. */
  createUploadPost(input: UploadPostInput): Promise<UploadPost>;
  /** The object at `key`, or null when it does not exist (expired or promoted). */
  headUpload(key: string): Promise<UploadedObject | null>;
}
