// /ai-rep/gaps - questions the AI could not answer (Phase 4 D4). Owner or admin only; the tenant always comes from the
// session.

import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { BadRequestError, ForbiddenError } from '../../common/errors/HttpErrors';
import { CopilotAccess } from '../copilot/copilot-permission.guard';
import { answerGap, dismissGap, listGaps, restoreGap } from './ai-rep.gaps';
import { stripControl } from './ai-rep.text';
import { GAP_STATUSES } from './ai-rep.types';

const listSchema = z.object({ status: z.enum(GAP_STATUSES).default('OPEN') }).strict();
const text = (max: number) => z.string().max(max * 4).transform((v) => stripControl(v).trim()).pipe(z.string().min(1).max(max));
const answerSchema = z.object({ question: text(300), answer: text(1000) }).strict();
const idSchema = z.string().uuid();

function requireAdmin(req: Request): void {
  const role = req.employee?.role as { isSystemRole?: boolean; name?: string } | undefined;
  if (!(role?.isSystemRole && (role.name === 'Owner' || role.name === 'Admin'))) throw new ForbiddenError('Only an owner or admin can do this.');
}

function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequestError(result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  return result.data;
}

function gapId(req: Request): string {
  const parsed = idSchema.safeParse(req.params.id);
  if (!parsed.success) throw new BadRequestError('Invalid id.');
  return parsed.data;
}

type Handler = (req: Request) => Promise<unknown>;
/** Owner or admin, then the handler; the answer goes in the usual { success, data } envelope. */
const admin = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  (async () => {
    requireAdmin(req);
    res.json({ success: true, data: await fn(req) });
  })().catch(next);
};

const tenantOf = (req: Request) => new CopilotAccess(req).tenantId;

export const gapsController = {
  list: admin((req) => listGaps(tenantOf(req), parse(listSchema, req.query).status)),
  answer: admin(async (req) => ({ gap: await answerGap(tenantOf(req), req.user!.userId, gapId(req), parse(answerSchema, req.body) as { question: string; answer: string }) })),
  dismiss: admin(async (req) => ({ gap: await dismissGap(tenantOf(req), req.user!.userId, gapId(req)) })),
  restore: admin(async (req) => ({ gap: await restoreGap(tenantOf(req), req.user!.userId, gapId(req)) })),
};
