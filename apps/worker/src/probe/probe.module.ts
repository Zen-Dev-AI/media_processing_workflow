import { Module } from '@nestjs/common';
import { FfprobeMediaProbe } from './ffprobe-media-probe.js';
import { MEDIA_PROBE } from './media-probe.js';

@Module({
  providers: [{ provide: MEDIA_PROBE, useClass: FfprobeMediaProbe }],
  exports: [MEDIA_PROBE],
})
export class ProbeModule {}
