// Phase 4 D4: the questions the AI could not answer. The routes, permissions and shapes are in place; nothing is
// recorded yet, so the lists are empty.

import { prisma } from '../../config/database';
import { NotFoundError } from '../../common/errors/HttpErrors';
import { AiRepGapList, AiRepGapStatus, AiRepKnowledgeGapView, GapsReport } from './ai-rep.types';

const switchedOn = async (tenantId: string): Promise<boolean> =>
  Boolean((await prisma.aiRepSettings.findUnique({ where: { tenantId }, select: { knowledgeGapsEnabled: true } }))?.knowledgeGapsEnabled);

export async function listGaps(tenantId: string, _status: AiRepGapStatus): Promise<AiRepGapList> {
  return { enabled: await switchedOn(tenantId), items: [], total: 0 };
}

const notFound = (): never => {
  throw new NotFoundError('Question not found');
};

export async function answerGap(_tenantId: string, _userId: string, _id: string, _input: { question: string; answer: string }): Promise<AiRepKnowledgeGapView> {
  return notFound();
}

export async function dismissGap(_tenantId: string, _userId: string, _id: string): Promise<AiRepKnowledgeGapView> {
  return notFound();
}

export async function restoreGap(_tenantId: string, _userId: string, _id: string): Promise<AiRepKnowledgeGapView> {
  return notFound();
}

export async function gapsReport(tenantId: string, _range: { from: Date; to: Date }): Promise<GapsReport> {
  return { enabled: await switchedOn(tenantId), measured: false, handovers: null, questions: null, leads: null, openNow: null, answered: null, top: [] };
}
