// The shape of the business knowledge, as it is stored and saved.

import { z } from 'zod';

export const text = (max: number) => z.string().trim().max(max);
export const nonEmpty = (max: number) => z.string().trim().min(1).max(max);

export const knowledgeSchema = z
  .object({
    pitch: text(600).default(''),
    products: z
      .array(
        z
          .object({
            name: nonEmpty(80),
            description: text(500).default(''),
            idealFor: text(300).optional(),
            price: text(120).optional(),
            benefits: z.array(nonEmpty(160)).max(6).optional(),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    offers: z.array(nonEmpty(240)).max(5).optional(),
    faqs: z.array(z.object({ question: nonEmpty(300), answer: nonEmpty(1000) }).strict()).max(40).optional(),
    objections: z.array(z.object({ objection: nonEmpty(300), answer: nonEmpty(1000) }).strict()).max(20).optional(),
    callToAction: text(160).default(''),
    bookingLink: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((v) => (v ? v : undefined))
      .refine((v) => v === undefined || /^https:\/\/[^\s]+$/i.test(v), { message: 'must be an https link' }),
    tone: z.enum(['friendly', 'formal']).optional(),
    neverSay: z.array(nonEmpty(200)).max(15).optional(),
    delivery: text(1000).optional(),
    value: text(1000).optional(),
  })
  .strict();
