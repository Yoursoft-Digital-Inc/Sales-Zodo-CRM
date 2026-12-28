// Full autopilot: the AI goes on by itself where it would otherwise hand the lead to a person. It still stops for a
// complaint, a legal matter, a request for a person, or when something fails. Approve first always wins over it.

import { prisma } from '../../config/database';
import { createOwnerTask, Enrollment, leadName, notifyOwner } from './ai-rep.actions';
import { hello } from './ai-rep.text';

export const fullAutopilot = (settings: { fullAutopilot?: boolean; mode: string }): boolean => settings.fullAutopilot === true && settings.mode === 'AUTOPILOT';

/** Answers in one conversation, and texts in a day: only a brake on two machines writing to each other. */
export const FULL_MAX_ANSWERS = 30;
export const FULL_MAX_TEXTS_PER_DAY = 15;
/** Ready-made answers in one run; after these the AI is clearly not coping and a person takes over. */
const MAX_FIXED = 2;

/** Why a person is needed, as the thinking step read it. */
export const PERSON_NEEDED = ['none', 'complaint', 'legal', 'asked_for_person'] as const;
export type PersonNeeded = Exclude<(typeof PERSON_NEEDED)[number], 'none'>;
export const PERSON_REASON: Record<PersonNeeded, string> = {
  complaint: 'has a complaint',
  legal: 'raised a legal matter',
  asked_for_person: 'asked to talk to a person',
};

/** The limits count from the last time a person let the AI go on. */
export async function countedSince(enrollment: Enrollment): Promise<Date> {
  const last = await prisma.aiRepEvent.findFirst({
    where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, type: 'RESUMED', createdAt: { gte: enrollment.startedAt } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  return last?.createdAt ?? enrollment.startedAt;
}

/** The answer when the AI wrote nothing fit to send. Null when this run already used its share. */
export async function fixedAnswer(enrollment: Enrollment, lead: { firstName: string | null }, about: 'meeting' | 'question', short = false): Promise<string | null> {
  const used = await prisma.aiRepEvent.count({
    where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, type: 'AUTO_REPLIED', createdAt: { gte: await countedSince(enrollment) }, metadata: { path: ['fixed'], equals: true } },
  });
  if (used >= MAX_FIXED) return null;
  const text =
    about === 'meeting'
      ? 'Thank you, I would be glad to arrange that. Which day and time suit you best?'
      : 'Thank you for your message. I want to give you only correct information, so I have passed this on to our team. What matters most to you right now?';
  return short ? text : `${hello(lead)}\n\n${text}`;
}

/** The lead was told the team has this, so the owner must know. */
export async function tellTeam(enrollment: Enrollment, lead: Parameters<typeof leadName>[0], unknown: string | null, thinking: string): Promise<void> {
  if (unknown) await notifyOwner(enrollment, `${leadName(lead)} asked something the AI does not know`, `${unknown} The AI said it passed this on and goes on with the lead. Add the answer to the business knowledge so it can answer next time.`);
  else await notifyOwner(enrollment, `${leadName(lead)} is waiting for something from your team`, `${thinking} The AI said it passed this on and goes on with the lead. Please send it to them.`);
}

/** No calendar time could be offered: the AI talks about a time, but only the owner can confirm it. */
export async function tellMeeting(enrollment: Enrollment, lead: Parameters<typeof leadName>[0], words: string): Promise<void> {
  const text = `They wrote: "${words.trim().slice(0, 300)}". The AI could not book it from your calendar, so please confirm a time with them.`;
  await notifyOwner(enrollment, `${leadName(lead)} wants a meeting`, text);
  await createOwnerTask(enrollment, lead, `Wants a meeting. ${text}`);
}

/** Answers of the AI since the limits last started again, on every channel. */
export async function answersSince(enrollment: Enrollment, since: Date): Promise<number> {
  return prisma.aiRepEvent.count({ where: { tenantId: enrollment.tenantId, enrollmentId: enrollment.id, type: 'AUTO_REPLIED', createdAt: { gte: since } } });
}
