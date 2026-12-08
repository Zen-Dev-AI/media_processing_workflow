import {
  isSupportedUploadContentType,
  MAX_UPLOAD_BYTES,
} from '@repo/contracts/uploads';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { jobKeys } from '~/api/jobs';
import { requestUpload, uploadFile } from '~/api/uploads';
import { Button } from '~/components/ui/button';
import { Card, CardContent } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { formatBytes } from '../lib/format';

/** Why `file` cannot be uploaded, or null when it can. */
function validateFile(file: File): string | null {
  if (!isSupportedUploadContentType(file.type)) {
    return 'Only audio and video files are accepted';
  }
  if (file.size === 0) {
    return 'The file is empty';
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return `Files must be ${formatBytes(MAX_UPLOAD_BYTES)} or smaller`;
  }
  return null;
}

/**
 * Uploads one audio or video file straight to storage (design D13). The job
 * appears in the list once storage reports the finished upload, so the form
 * only says processing will start; the table shows the rest.
 */
export function UploadForm() {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: async (selected: File) => {
      const { upload } = await requestUpload(selected);
      await uploadFile(upload, selected);
      return selected.name;
    },
    onSuccess: () => {
      setFile(null);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
      return queryClient.invalidateQueries({ queryKey: jobKeys.all });
    },
  });

  function onFileChange(selected: File | null) {
    uploadMutation.reset();
    setFile(selected);
    setFileError(selected ? validateFile(selected) : null);
  }

  const uploading = uploadMutation.isPending;

  return (
    <Card>
      <CardContent>
        <form
          data-testid="upload-form"
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (file && !validateFile(file)) {
              uploadMutation.mutate(file);
            }
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="upload-file">Audio or video file</Label>
            <Input
              ref={inputRef}
              id="upload-file"
              name="file"
              type="file"
              accept="audio/*,video/*"
              disabled={uploading}
              aria-invalid={fileError !== null}
              aria-describedby="upload-file-hint"
              onChange={(e) => onFileChange(e.target.files?.[0] ?? null)}
            />
            <p id="upload-file-hint" className="text-xs text-muted-foreground">
              Up to {formatBytes(MAX_UPLOAD_BYTES)}. Processing starts once the
              upload finishes.
            </p>
            {fileError && (
              <p role="alert" className="text-sm text-destructive">
                {fileError}
              </p>
            )}
          </div>

          {uploading && file && (
            <p role="status" className="text-sm text-muted-foreground">
              Uploading {file.name}...
            </p>
          )}
          {uploadMutation.isSuccess && (
            <p role="status" className="text-sm text-muted-foreground">
              Uploaded {uploadMutation.data}, processing will start shortly
            </p>
          )}
          {uploadMutation.error && (
            <p role="alert" className="text-sm text-destructive">
              {uploadMutation.error.message}
            </p>
          )}

          <Button
            type="submit"
            className="self-end"
            disabled={!file || fileError !== null || uploading}
          >
            {uploading ? 'Uploading...' : 'Upload'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
