import { z } from 'zod';
import { SERVICES } from '../shared/catalog.ts';

export const service = z.enum(SERVICES).describe('Service name');

export const timestamp = z
  .string()
  .max(32)
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(value) && !Number.isNaN(Date.parse(value)),
    {
      message: 'must be an ISO 8601 UTC time such as 2026-11-17T14:00:00Z',
    },
  )
  .describe('ISO 8601 UTC time, for example 2026-11-17T14:00:00Z');
