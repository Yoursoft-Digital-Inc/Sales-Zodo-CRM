// The switches in "Limits and leads" that save at once: what they are called, and what is asked before turning on one
// that starts contacting people.
import { confirmDialog } from "@/components/ui/confirm-dialog";
import type { AiRepSettings } from "../types";

export type AtOnceKey = "autoAssignNewLeads" | "allowPersonalEmails" | "threadMatchEnabled" | "reengageEnabled" | "knowledgeGapsEnabled";

const NAMES: Record<AtOnceKey, string> = {
  autoAssignNewLeads: "Assign new leads automatically",
  allowPersonalEmails: "Allow personal email addresses",
  threadMatchEnabled: "Recognise replies from other addresses",
  reengageEnabled: "Write again to quiet leads",
  knowledgeGapsEnabled: "Collect unanswered questions",
};

/** The success message of a save: a switch is named, anything else is "Settings saved". */
export function atOnceMessage(patch: Partial<AiRepSettings>): string {
  const keys = Object.keys(patch) as AtOnceKey[];
  return keys.length === 1 && NAMES[keys[0]] ? `${NAMES[keys[0]]}: turned ${patch[keys[0]] ? "on" : "off"}` : "Settings saved";
}

/** Asks before turning a switch on. Resolves true at once for the switches that contact nobody. */
export function confirmTurnOn(key: AtOnceKey, settings: AiRepSettings): Promise<boolean> {
  const approveFirst = settings.mode === "APPROVE_FIRST";
  // As the engine does it: "Approve first" holds only the first email to a lead (and answers to replies).
  const approval = approveFirst
    ? "Approve first is on: you approve the first email to each lead and the answers the AI writes to email replies. Planned follow-ups, meeting times and meeting emails, calls, and texts and WhatsApp messages (answers too) go without asking you."
    : "Autopilot is on: emails, and any calls or messages in your plan, are sent without anyone approving them.";
  const who: Partial<Record<AtOnceKey, string>> = {
    autoAssignNewLeads:
      "Every new lead from now on that has an email address (or a phone number, when calls are in your plan) and an owner will be contacted. Leads you already have are not added.",
    allowPersonalEmails: "Leads with a Gmail, Yahoo or similar personal address that the AI Sales Rep works on will be emailed too.",
    reengageEnabled: `Leads who never responded will get one more email ${settings.reengageAfterDays ?? 60} days after the last contact, at most 20 a day. This covers leads that finish while this is on; if it was on before, some may be due already.`,
  };
  if (!who[key]) return Promise.resolve(true);
  return confirmDialog(`${who[key]} ${approval}`, { title: `Turn on "${NAMES[key]}"?`, confirmLabel: "Turn on", destructive: false });
}
