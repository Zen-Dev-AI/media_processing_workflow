import { Module } from '@nestjs/common';
import { AnalysisClientsModule } from '../aws/analysis-clients.module.js';
import { SPEECH_TRANSCRIBER } from './speech-transcriber.js';
import { TranscribeSpeechTranscriber } from './transcribe-speech-transcriber.js';

@Module({
  imports: [AnalysisClientsModule],
  providers: [
    { provide: SPEECH_TRANSCRIBER, useClass: TranscribeSpeechTranscriber },
  ],
  exports: [SPEECH_TRANSCRIBER],
})
export class TranscribeModule {}
