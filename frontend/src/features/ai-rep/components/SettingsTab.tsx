import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Card, CardHead, Field, Segmented, Toggle } from "@/components/planora/tpl/ui";
import { TplAlert, TplLoading } from "@/pages/workspace-tpl/parts";
import { usePermissionSnapshot } from "@/hooks/usePermissionAccess";
import { aiRepApi } from "../services/ai-rep-service";
import { errorText, extendGaps, gapsValid, knowledgeMissing, missingText, parseGaps } from "../ai-rep-format";
import type { AiRepMode, AiRepSettings } from "../types";
import { useAiRepAction, useAiRepSettings } from "./useAiRep";
import { useReportDirty } from "./dirty";
import { atOnceMessage, confirmTurnOn, type AtOnceKey } from "./at-once";
import { FieldGroup } from "./FieldGroup";
import { CallsSettings } from "./CallsSettings";
import { MessagingSettings } from "./MessagingSettings";
import { LeadToClientSettings } from "./LeadToClientSettings";
import { MeetingsSettings } from "./MeetingsSettings";
import { IntroTestSettings } from "./IntroTestSettings";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The newly saved settings, keeping what was typed but not saved: a field edited here that did not change on the server. */
function keepEdits(draft: AiRepSettings, before: AiRepSettings, next: AiRepSettings): AiRepSettings {
  const kept = (Object.keys(next) as (keyof AiRepSettings)[]).filter((key) => !same(draft[key], before[key]) && same(next[key], before[key]));
  return { ...next, ...Object.fromEntries(kept.map((key) => [key, draft[key]])) };
}

export function SettingsTab() {
  const query = useAiRepSettings();
  const { isOwnerOrAdmin } = usePermissionSnapshot();
  const settings = query.data?.settings;
  const [draft, setDraft] = useState<AiRepSettings | null>(null);
  const [gaps, setGaps] = useState("");
  // The settings are read again after every switch, so a new read must not throw away unsaved typing.
  const shown = useRef<AiRepSettings | null>(null);
  const asking = useRef(false);
  useEffect(() => {
    if (!settings) return;
    const before = shown.current;
    shown.current = settings;
    setDraft((current) => (current && before ? keepEdits(current, before, settings) : settings));
    const text = settings.stepGapDays.join(", ");
    setGaps((current) => (before && current !== before.stepGapDays.join(", ") && same(before.stepGapDays, settings.stepGapDays) ? current : text));
  }, [settings]);

  const save = useAiRepAction((patch: Partial<AiRepSettings>) => aiRepApi.updateSettings(patch), atOnceMessage, { failed: "Could not save the settings" });
  const pauseAll = useAiRepAction((paused: boolean) => (paused ? aiRepApi.pauseAll() : aiRepApi.resumeAll()), "Updated", { failed: "Could not pause or resume" });

  // Typed and not saved with "Save settings" (the switches that save at once are never unsaved).
  const saved = (s: AiRepSettings) =>
    JSON.stringify([s.mode, s.emailSteps, s.quietStart, s.quietEnd, [...s.sendDays].sort(), s.maxPerLeadPerDay, s.maxPerTenantPerDay, s.reengageEnabled ? s.reengageAfterDays : null]);
  useReportDirty(
    "settings",
    Boolean(isOwnerOrAdmin && draft && settings && (saved({ ...draft, reengageEnabled: settings.reengageEnabled }) !== saved(settings) || gaps !== settings.stepGapDays.join(", "))),
  );

  if (query.isLoading || !draft) {
    return query.isError ? (
      <TplAlert action={<button type="button" className="btn soft sm" onClick={() => void query.refetch()}>Try again</button>}>
        Could not load settings. {errorText(query.error)}
      </TplAlert>
    ) : (
      <TplLoading label="Loading settings…" />
    );
  }

  const readOnly = !isOwnerOrAdmin;
  const missing = knowledgeMissing(draft.knowledge);
  const set = <K extends keyof AiRepSettings>(key: K, value: AiRepSettings[K]) => setDraft({ ...draft, [key]: value });
  const parsedGaps = parseGaps(gaps);
  const gapsOk = gapsValid(parsedGaps, draft.emailSteps);
  const windowOk = draft.quietStart < draft.quietEnd;
  // Re-engagement (D5): the number of days is saved with the other numbers.
  const days = draft.reengageAfterDays ?? 60;
  const daysOk = !draft.reengageEnabled || (Number.isInteger(days) && days >= 30 && days <= 365);
  const planStartsElsewhere = Boolean(draft.plan?.length && draft.plan[0].channel !== "EMAIL");
  const canSave = !readOnly && gapsOk && windowOk && daysOk && draft.sendDays.length > 0 && !save.isPending;

  const onSteps = (n: number) => {
    const steps = Math.min(6, Math.max(1, n || 1));
    const base = parseGaps(gaps) ?? draft.stepGapDays;
    const next = extendGaps(base, steps);
    setDraft({ ...draft, emailSteps: steps });
    setGaps(next.join(", "));
  };

  // These have their own switches, saved at once, so a plain save never carries them.
  // A switch is never disabled while saving (that would drop keyboard focus); a repeat press is ignored instead.
  const saveAtOnce = (key: AtOnceKey, on: boolean) => {
    setDraft((d) => (d ? { ...d, [key]: on } : d));
    save.mutate({ [key]: on }, { onError: () => setDraft((d) => (d ? { ...d, [key]: settings?.[key] === true } : d)) });
  };
  // Switching on something that starts contacting people is asked first.
  const toggleAtOnce = async (key: AtOnceKey, on: boolean) => {
    if (readOnly || save.isPending || asking.current) return;
    if (!on || !settings) return saveAtOnce(key, on);
    const control = document.activeElement as HTMLElement | null;
    asking.current = true;
    const ok = await confirmTurnOn(key, settings);
    asking.current = false;
    if (ok) saveAtOnce(key, on);
    control?.focus();
  };
  const toggleThreadMatch = (on: boolean) => void toggleAtOnce("threadMatchEnabled", on);

  const toggleEnabled = (on: boolean) => {
    if (readOnly || save.isPending) return;
    set("enabled", on);
    save.mutate({ enabled: on }, { onError: () => setDraft((d) => (d ? { ...d, enabled: settings?.enabled === true } : d)) });
  };

  const onSave = () => {
    save.mutate({
      mode: draft.mode,
      emailSteps: draft.emailSteps,
      stepGapDays: parsedGaps ?? undefined,
      quietStart: draft.quietStart,
      quietEnd: draft.quietEnd,
      sendDays: [...draft.sendDays].sort(),
      maxPerLeadPerDay: draft.maxPerLeadPerDay,
      maxPerTenantPerDay: draft.maxPerTenantPerDay,
      ...(draft.reengageEnabled && draft.reengageAfterDays !== settings?.reengageAfterDays ? { reengageAfterDays: draft.reengageAfterDays } : {}),
    });
  };

  return (
    <div className="wtp-stack ai-rep-settings">
      <TplAlert tone="accent">Connect your own WhatsApp, SMS and AI calling in <Link to="/settings/channels">Settings, Channels &amp; AI</Link>.</TplAlert>
      {readOnly ? <TplAlert tone="accent">Only an owner or admin can change these settings. You can see them here.</TplAlert> : null}

      <Card d={200}>
        <CardHead title="AI Sales Rep" sub="Switch it on to start working your leads" />
        <div className="wtp-pad ai-rep-form">
          <div className="ai-rep-switch" aria-busy={save.isPending}>
            <div>
              <strong>Switched on</strong>
              <small>{draft.enabled ? "Working on assigned leads." : missing.length ? `Fill in the business knowledge first. ${missingText(missing)}` : "Off. Nothing is sent."}</small>
            </div>
            <Toggle on={draft.enabled} onChange={toggleEnabled} disabled={readOnly} label="Switch AI Sales Rep on or off" />
          </div>
          <div className="ai-rep-switch" aria-busy={pauseAll.isPending}>
            <div>
              <strong>Pause everything</strong>
              <small>Stops all sending for every lead until you resume. Nothing is lost.</small>
            </div>
            <Toggle on={draft.paused} onChange={(on: boolean) => !readOnly && !pauseAll.isPending && pauseAll.mutate(on)} disabled={readOnly} label="Pause everything" />
          </div>
        </div>
      </Card>

      <Card d={260}>
        <CardHead title="How it works" sub="Mode, number of emails and when they go" />
        <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
          <FieldGroup label="Mode" hint="Approve first: you approve the first email to each lead and the answers it writes to email replies. Planned follow-ups, meeting times and meeting emails, calls, and texts and WhatsApp messages (answers too) go without asking. Autopilot: everything goes by itself.">
            <Segmented
              items={[{ value: "APPROVE_FIRST", label: "Approve first" }, { value: "AUTOPILOT", label: "Autopilot" }]}
              value={draft.mode}
              onChange={(v: AiRepMode) => set("mode", v)}
              label="Mode"
            />
          </FieldGroup>
          <div className="ai-rep-grid">
            <Field label="Number of emails" hint="1 to 6">
              <input className="input" type="number" min={1} max={6} value={draft.emailSteps} onChange={(e) => onSteps(Number(e.target.value))} />
            </Field>
            <Field label="Days from the first email" hint={gapsOk ? "One number per email, first is 0, each larger than the last" : `Enter ${draft.emailSteps} increasing numbers, starting at 0, up to 60`}>
              <input className="input" value={gaps} onChange={(e) => setGaps(e.target.value)} aria-invalid={!gapsOk} placeholder="0, 3, 7, 12" />
            </Field>
          </div>
          <div className="ai-rep-grid">
            <Field label="Sending starts" hint="Lead's local time">
              <input className="input" type="time" value={draft.quietStart} onChange={(e) => set("quietStart", e.target.value)} />
            </Field>
            <Field label="Sending ends" hint={windowOk ? undefined : "Must be later than the start"}>
              <input className="input" type="time" value={draft.quietEnd} onChange={(e) => set("quietEnd", e.target.value)} aria-invalid={!windowOk} />
            </Field>
          </div>
          <FieldGroup label="Sending days">
            <div className="ai-rep-days">
              {DAYS.map((label, day) => {
                const on = draft.sendDays.includes(day);
                return (
                  <button
                    key={label}
                    type="button"
                    className={on ? "btn accent sm" : "btn outline sm"}
                    aria-pressed={on}
                    onClick={() => set("sendDays", on ? draft.sendDays.filter((d) => d !== day) : [...draft.sendDays, day])}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </FieldGroup>
        </fieldset>
      </Card>

      <Card d={320}>
        <CardHead title="Limits and leads" sub="Keep it careful while you build trust" />
        <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
          <div className="ai-rep-grid">
            <Field label="Most emails per lead per day">
              <input className="input" type="number" min={1} max={10} value={draft.maxPerLeadPerDay} onChange={(e) => set("maxPerLeadPerDay", Number(e.target.value))} />
            </Field>
            <Field label="Most emails per day, all leads">
              <input className="input" type="number" min={1} max={1000} value={draft.maxPerTenantPerDay} onChange={(e) => set("maxPerTenantPerDay", Number(e.target.value))} />
            </Field>
          </div>
          <div className="ai-rep-switch" aria-busy={save.isPending}>
            <div>
              <strong>Assign new leads automatically</strong>
              <small>Every new lead with an email and an owner is added. Saves at once.</small>
            </div>
            <Toggle on={draft.autoAssignNewLeads} onChange={(on: boolean) => void toggleAtOnce("autoAssignNewLeads", on)} disabled={readOnly} label="Assign new leads automatically" />
          </div>
          <div className="ai-rep-switch" aria-busy={save.isPending}>
            <div>
              <strong>Allow personal email addresses</strong>
              <small>Gmail, Yahoo and similar. Off by default. Saves at once.</small>
            </div>
            <Toggle on={draft.allowPersonalEmails} onChange={(on: boolean) => void toggleAtOnce("allowPersonalEmails", on)} disabled={readOnly} label="Allow personal email addresses" />
          </div>
          <div className="ai-rep-switch" aria-busy={save.isPending}>
            <div>
              <strong>Recognise replies from other addresses</strong>
              <small>
                {draft.threadMatchEnabled
                  ? "On. A reply that answers an AI email counts for its lead even from another address (a colleague, a personal account). Those replies always go to you. See Results."
                  : "Off. Only replies from the lead's own email address are picked up."}
                {" Saves at once."}
              </small>
            </div>
            <Toggle on={draft.threadMatchEnabled === true} onChange={toggleThreadMatch} disabled={readOnly} label="Recognise replies from other addresses" />
          </div>
          <div className="ai-rep-switch" aria-busy={save.isPending}>
            <div>
              <strong>Write again to quiet leads</strong>
              <small>
                {draft.reengageEnabled
                  ? `On. A lead who never responded gets one more try ${days} days after the last contact, unless an email already said you would not write again. One not started within 90 days of that date is dropped.`
                  : "Off. When on, a lead who never responded gets one more try after a quiet period. One not started within 90 days of its date is dropped."}
                {" Saves at once."}
              </small>
            </div>
            <Toggle on={draft.reengageEnabled === true} onChange={(on: boolean) => void toggleAtOnce("reengageEnabled", on)} disabled={readOnly} label="Write again to quiet leads" />
          </div>
          {draft.reengageEnabled && planStartsElsewhere ? (
            <TplAlert tone="amber">Your plan starts with a call or a message, so no lead is started again by itself: the new opening is written for an email. Start the plan with an email to use this.</TplAlert>
          ) : null}
          {draft.reengageEnabled ? (
            <div className="ai-rep-grid">
              <Field label="Days to wait before writing again" hint={daysOk ? "30 to 365, counted from the last email, message or call" : "Enter a whole number from 30 to 365"}>
                <input className="input" type="number" min={30} max={365} value={days || ""} aria-invalid={!daysOk} onChange={(e) => set("reengageAfterDays", Number(e.target.value))} />
              </Field>
            </div>
          ) : null}
          <div className="ai-rep-switch" aria-busy={save.isPending}>
            <div>
              <strong>Collect unanswered questions</strong>
              <small>
                {draft.knowledgeGapsEnabled
                  ? "On. When the AI cannot answer an email, SMS or WhatsApp question from your business knowledge and passes the lead to you, the question is listed on the Knowledge tab. Calls are not covered."
                  : "Off. Questions the AI cannot answer are passed to you and not listed."}
                {" Saves at once."}
              </small>
            </div>
            <Toggle on={draft.knowledgeGapsEnabled === true} onChange={(on: boolean) => void toggleAtOnce("knowledgeGapsEnabled", on)} disabled={readOnly} label="Collect unanswered questions" />
          </div>
        </fieldset>
        {!readOnly ? (
          <div className="wtp-pad wtp-row ai-rep-save">
            <button type="button" className="btn accent" disabled={!canSave} onClick={onSave}>{save.isPending ? "Saving…" : "Save settings"}</button>
          </div>
        ) : null}
      </Card>

      <LeadToClientSettings settings={settings!} readOnly={readOnly} />
      <IntroTestSettings readOnly={readOnly} />
      <CallsSettings settings={settings!} readOnly={readOnly} />
      <MessagingSettings settings={settings!} readOnly={readOnly} />
      <MeetingsSettings settings={settings!} readOnly={readOnly} />
    </div>
  );
}
