import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Card, CardHead, Field, Segmented, Toggle } from "@/components/planora/tpl/ui";
import { TplAlert, TplLoading } from "@/pages/workspace-tpl/parts";
import { usePermissionSnapshot } from "@/hooks/usePermissionAccess";
import { aiRepApi } from "../services/ai-rep-service";
import { errorText, extendGaps, gapsValid, knowledgeMissing, missingText, parseGaps } from "../ai-rep-format";
import type { AiRepMode, AiRepSettings } from "../types";
import { useAiRepAction, useAiRepSettings } from "./useAiRep";
import { FieldGroup } from "./FieldGroup";
import { CallsSettings } from "./CallsSettings";
import { MessagingSettings } from "./MessagingSettings";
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
  useEffect(() => {
    if (!settings) return;
    const before = shown.current;
    shown.current = settings;
    setDraft((current) => (current && before ? keepEdits(current, before, settings) : settings));
    const text = settings.stepGapDays.join(", ");
    setGaps((current) => (before && current !== before.stepGapDays.join(", ") && same(before.stepGapDays, settings.stepGapDays) ? current : text));
  }, [settings]);

  const save = useAiRepAction((patch: Partial<AiRepSettings>) => aiRepApi.updateSettings(patch), "Settings saved");
  const pauseAll = useAiRepAction((paused: boolean) => (paused ? aiRepApi.pauseAll() : aiRepApi.resumeAll()), "Updated");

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
  const toggleAtOnce = (key: "threadMatchEnabled" | "reengageEnabled" | "knowledgeGapsEnabled", on: boolean) => {
    if (readOnly) return;
    set(key, on);
    save.mutate({ [key]: on }, { onError: () => setDraft((d) => (d ? { ...d, [key]: settings?.[key] === true } : d)) });
  };
  const toggleThreadMatch = (on: boolean) => toggleAtOnce("threadMatchEnabled", on);


  const toggleEnabled = (on: boolean) => {
    if (readOnly) return;
    set("enabled", on);
    save.mutate({ enabled: on }, { onError: () => setDraft((d) => (d ? { ...d, enabled: settings?.enabled === true } : d)) });
  };

  const onSave = () => {
    save.mutate({
      mode: draft.mode,
      autoAssignNewLeads: draft.autoAssignNewLeads,
      emailSteps: draft.emailSteps,
      stepGapDays: parsedGaps ?? undefined,
      quietStart: draft.quietStart,
      quietEnd: draft.quietEnd,
      sendDays: [...draft.sendDays].sort(),
      maxPerLeadPerDay: draft.maxPerLeadPerDay,
      maxPerTenantPerDay: draft.maxPerTenantPerDay,
      allowPersonalEmails: draft.allowPersonalEmails,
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
          <div className="ai-rep-switch">
            <div>
              <strong>Switched on</strong>
              <small>{draft.enabled ? "Working on assigned leads." : missing.length ? `Fill in the business knowledge first. ${missingText(missing)}` : "Off. Nothing is sent."}</small>
            </div>
            <Toggle on={draft.enabled} onChange={toggleEnabled} disabled={readOnly || save.isPending} label="Switch AI Sales Rep on or off" />
          </div>
          <div className="ai-rep-switch">
            <div>
              <strong>Pause everything</strong>
              <small>Stops all sending for every lead until you resume. Nothing is lost.</small>
            </div>
            <Toggle on={draft.paused} onChange={(on: boolean) => !readOnly && pauseAll.mutate(on)} disabled={readOnly || pauseAll.isPending} label="Pause everything" />
          </div>
        </div>
      </Card>

      <Card d={260}>
        <CardHead title="How it works" sub="Mode, number of emails and when they go" />
        <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
          <FieldGroup label="Mode" hint="Approve first: you read the first email to each lead before it goes. Autopilot: it sends by itself.">
            <Segmented
              items={[{ value: "APPROVE_FIRST", label: "Approve first" }, { value: "AUTOPILOT", label: "Autopilot" }]}
              value={draft.mode}
              onChange={(v: AiRepMode) => set("mode", v)}
              label="Mode"
            />
          </FieldGroup>
          <div className="ai-rep-grid">
            <Field label="Number of emails" hint="1 to 6">
              <input type="number" min={1} max={6} value={draft.emailSteps} onChange={(e) => onSteps(Number(e.target.value))} />
            </Field>
            <Field label="Days from the first email" hint={gapsOk ? "One number per email, first is 0, each larger than the last" : `Enter ${draft.emailSteps} increasing numbers, starting at 0, up to 60`}>
              <input value={gaps} onChange={(e) => setGaps(e.target.value)} aria-invalid={!gapsOk} placeholder="0, 3, 7, 12" />
            </Field>
          </div>
          <div className="ai-rep-grid">
            <Field label="Sending starts" hint="Lead's local time">
              <input type="time" value={draft.quietStart} onChange={(e) => set("quietStart", e.target.value)} />
            </Field>
            <Field label="Sending ends" hint={windowOk ? undefined : "Must be later than the start"}>
              <input type="time" value={draft.quietEnd} onChange={(e) => set("quietEnd", e.target.value)} aria-invalid={!windowOk} />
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
              <input type="number" min={1} max={10} value={draft.maxPerLeadPerDay} onChange={(e) => set("maxPerLeadPerDay", Number(e.target.value))} />
            </Field>
            <Field label="Most emails per day, all leads">
              <input type="number" min={1} max={1000} value={draft.maxPerTenantPerDay} onChange={(e) => set("maxPerTenantPerDay", Number(e.target.value))} />
            </Field>
          </div>
          <div className="ai-rep-switch">
            <div>
              <strong>Assign new leads automatically</strong>
              <small>Every new lead with an email and an owner is added.</small>
            </div>
            <Toggle on={draft.autoAssignNewLeads} onChange={(on: boolean) => !readOnly && set("autoAssignNewLeads", on)} label="Assign new leads automatically" />
          </div>
          <div className="ai-rep-switch">
            <div>
              <strong>Allow personal email addresses</strong>
              <small>Gmail, Yahoo and similar. Off by default.</small>
            </div>
            <Toggle on={draft.allowPersonalEmails} onChange={(on: boolean) => !readOnly && set("allowPersonalEmails", on)} label="Allow personal email addresses" />
          </div>
          <div className="ai-rep-switch">
            <div>
              <strong>Match replies by thread</strong>
              <small>
                {draft.threadMatchEnabled
                  ? "On. A reply that answers an AI email counts for its lead even from another address (a colleague, a personal account). Those replies always go to you. See Results."
                  : "Off. Only replies from the lead's own email address are picked up."}
              </small>
            </div>
            <Toggle on={draft.threadMatchEnabled === true} onChange={toggleThreadMatch} disabled={readOnly || save.isPending} label="Match replies by thread" />
          </div>
          <div className="ai-rep-switch">
            <div>
              <strong>Write again to quiet leads</strong>
              <small>
                {draft.reengageEnabled
                  ? `On. A lead who never responded gets one more try with a new opening, ${days} days after the last contact. Once per lead, at most 20 a day.`
                  : "Off. A lead who never responded stays finished until you add them again."}
                {" "}A lead whose emails said you would not write again is never written to by itself. That includes leads who finished before this was switched on. A lead that cannot be started within 90 days of its date (no email or owner, or this switched off for months) is dropped.
              </small>
            </div>
            <Toggle on={draft.reengageEnabled === true} onChange={(on: boolean) => toggleAtOnce("reengageEnabled", on)} disabled={readOnly || save.isPending} label="Write again to quiet leads" />
          </div>
          {draft.reengageEnabled && planStartsElsewhere ? (
            <TplAlert tone="amber">Your plan starts with a call or a message, so no lead is started again by itself: the new opening is written for an email. Start the plan with an email to use this.</TplAlert>
          ) : null}
          {draft.reengageEnabled ? (
            <div className="ai-rep-grid">
              <Field label="Days to wait before writing again" hint={daysOk ? "30 to 365, counted from the last email, message or call" : "Enter a whole number from 30 to 365"}>
                <input type="number" min={30} max={365} value={days || ""} aria-invalid={!daysOk} onChange={(e) => set("reengageAfterDays", Number(e.target.value))} />
              </Field>
            </div>
          ) : null}
          <div className="ai-rep-switch">
            <div>
              <strong>Collect unanswered questions</strong>
              <small>
                {draft.knowledgeGapsEnabled
                  ? "On. When the AI cannot answer an email, SMS or WhatsApp question from your business knowledge and passes the lead to you, the question is listed on the Knowledge tab. Calls are not covered."
                  : "Off. Questions the AI cannot answer are passed to you and not listed."}
              </small>
            </div>
            <Toggle on={draft.knowledgeGapsEnabled === true} onChange={(on: boolean) => toggleAtOnce("knowledgeGapsEnabled", on)} disabled={readOnly || save.isPending} label="Collect unanswered questions" />
          </div>
        </fieldset>
        {!readOnly ? (
          <div className="wtp-pad wtp-row">
            <button type="button" className="btn accent" disabled={!canSave} onClick={onSave}>{save.isPending ? "Saving…" : "Save settings"}</button>
          </div>
        ) : null}
      </Card>

      <IntroTestSettings readOnly={readOnly} />
      <CallsSettings settings={settings!} readOnly={readOnly} />
      <MessagingSettings settings={settings!} readOnly={readOnly} />
      <MeetingsSettings settings={settings!} readOnly={readOnly} />
    </div>
  );
}
