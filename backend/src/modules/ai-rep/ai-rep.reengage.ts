// Phase 4 D5: re-engagement (writing once more, after a quiet period, to a lead who never responded). The engine, writer,
// intro test, thinking step, worker, service and report already call these; the bodies do nothing yet.

import type { Enrollment } from './ai-rep.actions';
import type { getSettings } from './ai-rep.settings';
import type { ReengageReport } from './ai-rep.types';
import type { StepEmail, WriterEnrollment } from './ai-rep.writer';

type Settings = Awaited<ReturnType<typeof getSettings>>;

/** Maintenance step: start the leads whose quiet period is over. Returns how many were started. */
export async function sweepReengagement(_now: Date): Promise<number> {
  return 0;
}

/** Asked when a run ends with no response: may this lead be started again later? Saved with that ending. */
export async function reengageAllowedAfterRun(_enrollment: Enrollment, _settings: Settings): Promise<boolean> {
  return false;
}

/** Is the current run one that re-engagement started (reengagedAt >= startedAt)? */
export function isReengagedRun(_run: { startedAt?: Date | null; reengagedAt?: Date | null }): boolean {
  return false;
}

/** The instruction for this step of a re-engaged run; null = the normal instruction. */
export function reengageInstruction(_input: {
  enrollment: WriterEnrollment;
  reengageEnabled: boolean;
  /** 1-based. */
  stepNumber: number;
  totalSteps: number;
  product: string;
  callToAction: string;
}): string | null {
  return null;
}

/** Writes a step email. "extra" is added to the instruction of a rewrite. A repeated subject goes to a person. */
export async function writeReengageEmail(
  _enrollment: Enrollment,
  write: (extra?: string) => Promise<StepEmail>,
): Promise<{ email: StepEmail; repeatedSubject: boolean }> {
  return { email: await write(), repeatedSubject: false };
}

/** A reason why a re-engaged lead must not be contacted now, or null. */
export async function reengageBlockedNow(_enrollment: Enrollment, _lead: { id: string; email?: string | null }, _now: Date): Promise<string | null> {
  return null;
}

/** The Results block for [from, to). */
export async function reengageReport(_tenantId: string, _range: { from: Date; to: Date }, _now: Date): Promise<ReengageReport> {
  return { enabled: false, reengaged: 0, firstEmails: 0, replied: 0, interested: 0, meetings: 0, waiting: 0 };
}
