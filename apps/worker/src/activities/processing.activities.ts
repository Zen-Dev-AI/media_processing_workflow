import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import type { JobScenario } from '@repo/contracts';
import { ApplicationFailure } from '@temporalio/common';
import type { ProcessingActivitiesApi } from './activities.js';

/** How long the placeholder step pretends to work. */
export const SIMULATED_PROCESSING_MS = 1000;

export const SIMULATED_FAILURE_MESSAGE = 'Simulated processing failure';
export const SIMULATED_FAILURE_TYPE = 'SimulatedProcessingFailure';

/**
 * TEMPORARY placeholder for real media processing (walking skeleton). The
 * job's `scenario` decides the outcome. `fail` throws a *retryable* failure
 * on every attempt, so the e2e failure path exercises Temporal's whole retry
 * policy (design D8) before the job is marked failed.
 */
@Injectable()
export class ProcessingActivities implements ProcessingActivitiesApi {
  private readonly logger = new Logger(ProcessingActivities.name);

  async simulateProcessing(scenario: JobScenario): Promise<void> {
    await sleep(SIMULATED_PROCESSING_MS);

    if (scenario === 'fail') {
      this.logger.warn('Simulated processing failed (scenario "fail")');
      throw ApplicationFailure.retryable(
        SIMULATED_FAILURE_MESSAGE,
        SIMULATED_FAILURE_TYPE,
      );
    }
    this.logger.log('Simulated processing succeeded');
  }
}
