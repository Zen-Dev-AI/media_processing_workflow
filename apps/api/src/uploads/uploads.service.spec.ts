import { CreateUploadResponseSchema } from '@repo/contracts/uploads';
import { vi } from 'vitest';
import type { UploadStorage } from '../storage/upload-storage.js';
import { UploadsService } from './uploads.service.js';

describe('UploadsService', () => {
  const expiresAt = new Date('2026-12-08T12:15:00.000Z');
  const createUploadPost = vi.fn<UploadStorage['createUploadPost']>();
  const headUpload = vi.fn<UploadStorage['headUpload']>();
  const service = new UploadsService({ createUploadPost, headUpload });
  const request = {
    filename: 'clip.mp4',
    contentType: 'video/mp4',
    sizeBytes: 10_604,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    createUploadPost.mockResolvedValue({
      url: 'http://localhost:4566/ingest',
      fields: { key: 'uploads/x', Policy: 'p' },
      expiresAt,
    });
  });

  it('reserves a new job id and signs an upload for it', async () => {
    const response = await service.create(request);

    expect(CreateUploadResponseSchema.parse(response)).toEqual(response);
    expect(createUploadPost).toHaveBeenCalledWith({
      jobId: response.jobId,
      ...request,
    });
    expect(response).toMatchObject({
      upload: {
        url: 'http://localhost:4566/ingest',
        fields: { key: 'uploads/x', Policy: 'p' },
      },
      expiresAt: '2026-12-08T12:15:00.000Z',
    });
  });

  it('reserves a different job id for every request', async () => {
    const first = await service.create(request);
    const second = await service.create(request);

    expect(first.jobId).not.toBe(second.jobId);
  });

  it('never looks at storage for existing uploads', async () => {
    await service.create(request);

    expect(headUpload).not.toHaveBeenCalled();
  });
});
