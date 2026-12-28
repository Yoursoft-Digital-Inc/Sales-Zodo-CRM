// From lead to client: what the AI may do beyond writing. It looks the lead up, goes on after a call, decides about a yes,
// and asks for feedback. Everything is off until switched on; each switch saves at once.
import { useEffect, useState } from "react";
import { Card, CardHead, Field, Segmented, Toggle } from "@/components/planora/tpl/ui";
import { TplAlert } from "@/pages/workspace-tpl/parts";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { aiRepApi } from "../services/ai-rep-service";
import type { AiRepConvertMode, AiRepSettings } from "../types";
import { useAiRepAction } from "./useAiRep";
import { useReportDirty } from "./dirty";
import { FieldGroup } from "./FieldGroup";

type SwitchKey = "fullAutopilot" | "researchEnabled" | "continueAfterCallEnabled" | "feedbackEnabled" | "requireCallConsent" | "requireSenderAddress";

const SWITCHES: Array<{ key: SwitchKey; name: string; text: string; ask?: string }> = [
  {
    key: "fullAutopilot",
    name: "Full autopilot",
    text: "The AI does everything by itself and only informs you. It stops for you only for a complaint or legal matter, a lead who asks for a person, or something that fails: a call that cannot be placed, a mailbox error, an answer it could not write, too many answers in one conversation, or a lead without an email address who wants more on the phone. It never gives a discount: it states the prices you wrote. Turning it off leaves the settings below as they are. Choosing Approve first, turning off \"Go on after a call\", or setting \"Make a lead a client\" to anything but Automatic turns it off.",
    ask: "The AI will answer every lead, plan calls and make clients without asking you. This also sets Mode to Autopilot, turns on \"Go on after a call\", sets \"Make a lead a client\" to Automatic, and turns on meeting booking if your working hours are saved. When it does not know an answer it says so to the lead and tells you. Leads that already wait for you stay there until you choose \"Let the AI continue\".",
  },
  {
    key: "researchEnabled",
    name: "Research each lead first",
    text: "Before the first contact the AI reads the lead's website, works out what they do and plans the pitch. It asks for missing details one at a time and fills them in on the lead. Only empty fields are filled.",
  },
  {
    key: "continueAfterCallEnabled",
    name: "Go on after a call",
    text: "When a lead is interested on the phone, the AI takes the next step by email: an answer, meeting times or a later contact. Off: every such call is passed to you.",
    ask: "After a call with an interested lead, the AI will write to them itself instead of passing the lead to you. In Approve first you still approve its answers.",
  },
  {
    key: "feedbackEnabled",
    name: "Follow up after meetings and ask for feedback",
    text: "A day after a meeting the AI asks how it went. A week after a lead becomes a client, or three days after a no, it asks two short questions once. Answers are kept on the lead and sent to you.",
    ask: "Leads will get one email after a meeting, and one feedback email after they buy or say no. The feedback email goes without asking you, in Approve first too. Leads who opted out are never asked.",
  },
  {
    key: "requireCallConsent",
    name: "Call only leads who agreed to AI calls",
    text: "A lead is phoned only when their consent is recorded on the lead page, or when they asked for the call. Many places, Canada and the US among them, require this for AI calls. Check the rules with a lawyer before you start calling.",
  },
  {
    key: "requireSenderAddress",
    name: "No AI emails without a business address",
    text: "AI emails wait until the business address below is filled in, then go on by themselves. Messages about a booked meeting still go.",
  },
];

const MODES: Array<{ value: AiRepConvertMode; label: string; text: string }> = [
  { value: "OFF", label: "Off", text: "The AI passes a lead who wants to buy to you, as before." },
  { value: "ASK", label: "Ask me", text: "When a lead writes a clear yes, accepts a quote or proposal, or pays an invoice, you get the proof and make them a client yourself." },
  { value: "AUTO", label: "Automatic", text: "On a clear written yes, or an accepted quote or proposal, the AI makes the client itself. A paid invoice, or a document that already has a client, still comes to you, except in Full autopilot. If the name or business is missing it asks for it once first. Interest, a meeting or a yes on the phone is never enough. In Approve first a written yes still comes to you." },
];

export function LeadToClientSettings({ settings, readOnly }: { settings: AiRepSettings; readOnly: boolean }) {
  const save = useAiRepAction((patch: Partial<AiRepSettings>) => aiRepApi.updateSettings(patch), (patch) => {
    const item = SWITCHES.find((s) => s.key in patch);
    return item ? `${item.name}: turned ${patch[item.key] ? "on" : "off"}` : "Settings saved";
  }, { failed: "Could not save the settings" });
  const stored = settings.senderAddress ?? "";
  const [address, setAddress] = useState(stored);
  useEffect(() => setAddress(stored), [stored]);
  const changed = address.trim() !== stored;
  useReportDirty("lead-to-client", !readOnly && changed);

  // The value being saved is shown at once; after a failure the stored one comes back.
  const pending = save.isPending ? save.variables : undefined;
  const mode = pending?.convertMode ?? settings.convertMode ?? "OFF";

  const toggle = async (item: (typeof SWITCHES)[number], on: boolean) => {
    if (readOnly || save.isPending) return;
    if (on && item.ask && !(await confirmDialog(item.ask, { title: `Turn on "${item.name}"?`, confirmLabel: "Turn on", destructive: false }))) return;
    save.mutate({ [item.key]: on });
  };
  const chooseMode = async (next: AiRepConvertMode) => {
    if (readOnly || save.isPending || next === mode) return;
    if (next === "AUTO" && !(await confirmDialog("The AI will turn leads into clients without asking you, when there is proof they bought. You are told each time.", { title: "Make clients automatically?", confirmLabel: "Turn on", destructive: false }))) return;
    save.mutate({ convertMode: next });
  };

  return (
    <Card d={360} data-testid="ai-rep-lead-to-client">
      <CardHead title="From lead to client" sub="What the AI does by itself, from research to the sale. Saves at once" />
      <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
        {SWITCHES.map((item) => (
          <div className="ai-rep-switch" key={item.key} aria-busy={save.isPending}>
            <div>
              <strong>{item.name}</strong>
              <small>{item.text}</small>
            </div>
            <Toggle on={(pending?.[item.key] ?? settings[item.key]) === true} onChange={(on: boolean) => void toggle(item, on)} disabled={readOnly} label={item.name} />
          </div>
        ))}
        {settings.fullAutopilot && !settings.bookingEnabled ? (
          <TplAlert tone="amber">Meeting booking is off, so the AI can only ask leads for a time and you have to confirm it. Save your working hours and turn on booking to let the AI book by itself.</TplAlert>
        ) : null}
        {settings.callsEnabled && !settings.requireCallConsent ? (
          <TplAlert tone="amber">Calls are on and leads are phoned without recorded consent. Turn on "Call only leads who agreed to AI calls" unless you are sure you do not need it.</TplAlert>
        ) : null}
        {settings.requireSenderAddress && !stored ? (
          <TplAlert tone="amber">AI emails are waiting: fill in the business address below.</TplAlert>
        ) : null}
        <FieldGroup label="Make a lead a client" hint={MODES.find((m) => m.value === mode)?.text}>
          <Segmented items={MODES.map(({ value, label }) => ({ value, label }))} value={mode} onChange={(v: AiRepConvertMode) => void chooseMode(v)} label="Make a lead a client" />
        </FieldGroup>
        <Field label="Business address under AI emails" hint="Shown at the bottom of every AI email. Email laws in Canada and the US ask for it.">
          <input className="input" maxLength={200} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Business name, street, city, postal code" />
        </Field>
        {!readOnly && changed ? (
          <div>
            <button type="button" className="btn accent sm" disabled={save.isPending} onClick={() => save.mutate({ senderAddress: address.trim() || null })}>
              {save.isPending ? "Saving…" : "Save address"}
            </button>
          </div>
        ) : null}
      </fieldset>
    </Card>
  );
}
