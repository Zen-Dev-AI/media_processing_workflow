// Vitest setup: keep Nest's logger quiet so test output shows only results.
import { Logger } from '@nestjs/common';

Logger.overrideLogger(false);
