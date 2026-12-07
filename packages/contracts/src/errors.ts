import { z } from 'zod';

export const ApiErrorResponseSchema = z.object({
  statusCode: z.number().int(),
  message: z.string(),
  requestId: z.string().optional(),
  timestamp: z.iso.datetime(),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
