import { Module } from '@nestjs/common';
import { FfmpegMediaTranscoder } from './ffmpeg-media-transcoder.js';
import { MEDIA_TRANSCODER } from './media-transcoder.js';

@Module({
  providers: [{ provide: MEDIA_TRANSCODER, useClass: FfmpegMediaTranscoder }],
  exports: [MEDIA_TRANSCODER],
})
export class TranscodeModule {}
