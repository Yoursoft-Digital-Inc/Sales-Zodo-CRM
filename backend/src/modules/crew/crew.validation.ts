import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max).nullish();
const lat = z.number().min(-90).max(90).nullish();
const lng = z.number().min(-180).max(180).nullish();

/** Fields not named here still reach the service, which reads only the ones it knows. */
export const clockInSchema = z.object({
  body: z.object({
    projectId: text(64),
    taskId: text(64),
    phase: text(100),
    description: text(2000),
    billable: z.boolean().nullish(),
    hourlyRate: z.coerce.number().min(0).max(100_000).optional(),
    lat,
    lng,
  }).passthrough(),
});

export const clockOutSchema = z.object({
  body: z.object({
    pausedSeconds: z.coerce.number().min(0).max(31 * 86_400).optional(),
    notes: text(5000),
    lat,
    lng,
  }).passthrough(),
});

export const locationPingSchema = z.object({
  body: z.object({
    timeEntryId: z.string().min(1).max(64),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracy: z.number().min(0).nullish(),
  }).passthrough(),
});
