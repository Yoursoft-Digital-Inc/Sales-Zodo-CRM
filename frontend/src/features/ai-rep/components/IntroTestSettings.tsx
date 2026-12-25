// Phase 4 D2: the first email test in Settings. The owner writes two versions of how the first email opens and switches
// the test on; new leads are split evenly between them. Off until switched on. The numbers, and the pick of the version
// to keep, are on the Results tab.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Chip, Field, Toggle } from "@/components/planora/tpl/ui";
import { TplAlert, TplLoading } from "@/pages/workspace-tpl/parts";
import { useToast } from "@/components/ui/use-toast";
import { errorText } from "../ai-rep-format";
import { reportsApi, type IntroTestConfig } from "../reports/reports-service";
import { useReportDirty } from "./dirty";
import { INTRO_TEXT_MAX, introProblem, introTestKey, normIntro } from "./intro-test-format";


export function IntroTestSettings({ readOnly }: { readOnly: boolean }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const query = useQuery({ queryKey: introTestKey, queryFn: () => reportsApi.introTest(), enabled: !readOnly, retry: false });
  const [draft, setDraft] = useState<{ enabled: boolean; a: string; b: string } | null>(null);
  useEffect(() => {
    if (query.data) setDraft({ enabled: query.data.enabled, a: query.data.a, b: query.data.b });
  }, [query.data]);
  const save = useMutation({
    mutationFn: (input: { enabled: boolean; a: string; b: string }) => reportsApi.saveIntroTest(input),
    onSuccess: (saved: IntroTestConfig) => {
      client.setQueryData(introTestKey, saved);
      void client.invalidateQueries({ queryKey: ["ai-rep", "reports"] });
      toast({ title: "First email test saved" });
    },
    onError: (e) => toast({ title: "Could not save the first email test", description: errorText(e), variant: "destructive" }),
  });

  useReportDirty(
    "intro-test",
    Boolean(!readOnly && draft && query.data && (draft.enabled !== query.data.enabled || normIntro(draft.a) !== query.data.a || normIntro(draft.b) !== query.data.b)),
  );

  const head = <CardHead title="First email test" sub="Try two ways of opening the first email and see which gets more replies" />;
  if (readOnly) {
    return (
      <Card d={400}>
        {head}
        <div className="wtp-pad"><p className="lp-muted">Only an owner or admin can see and change the first email test.</p></div>
      </Card>
    );
  }
  if (query.isError) {
    return (
      <Card d={400}>
        {head}
        <div className="wtp-pad">
          <TplAlert action={<button type="button" className="btn soft sm" onClick={() => void query.refetch()}>Try again</button>}>Could not load the first email test. {errorText(query.error)}</TplAlert>
        </div>
      </Card>
    );
  }
  if (!draft || !query.data) {
    return <Card d={400}>{head}<div className="wtp-pad"><TplLoading label="Loading…" /></div></Card>;
  }

  const stored = query.data;
  const problem = introProblem(draft);
  const textsChanged = normIntro(draft.a) !== stored.a || normIntro(draft.b) !== stored.b;
  const dirty = textsChanged || draft.enabled !== stored.enabled;
  const restarts = textsChanged && Boolean(stored.testId);

  return (
    <Card d={400} data-testid="ai-rep-intro-test-settings">
      <CardHead title="First email test" sub="Try two ways of opening the first email and see which gets more replies">
        {stored.enabled ? <Chip tone={stored.winner ? "green" : "accent"} className="ai-rep-chip">{stored.winner ? `Version ${stored.winner} picked` : "Testing"}</Chip> : <Chip tone="muted">Off</Chip>}
      </CardHead>
      <div className="wtp-pad ai-rep-form">
        <div className="ai-rep-switch">
          <div>
            <strong>Test two first emails</strong>
            <small>
              {draft.enabled
                ? "New leads are split evenly between version A and B. The Results tab shows the reply rate of each. Nothing is chosen for you: once each version has 100 sends you pick the one to keep."
                : "Off. Every first email is written the same way, as before."}
            </small>
          </div>
          <Toggle on={draft.enabled} onChange={(on: boolean) => setDraft({ ...draft, enabled: on })} disabled={save.isPending} label="Test two first emails" />
        </div>
        <div className="ai-rep-grid">
          <Field label="Version A: how the first email opens" hint={`${draft.a.length} of ${INTRO_TEXT_MAX}. For example: open with a question about their busiest season.`}>
            <textarea className="input" aria-label="Version A" rows={3} maxLength={INTRO_TEXT_MAX} value={draft.a} onChange={(e) => setDraft({ ...draft, a: e.target.value })} />
          </Field>
          <Field label="Version B: how the first email opens" hint={`${draft.b.length} of ${INTRO_TEXT_MAX}. For example: open with a one-line story of a customer like them.`}>
            <textarea className="input" aria-label="Version B" rows={3} maxLength={INTRO_TEXT_MAX} value={draft.b} onChange={(e) => setDraft({ ...draft, b: e.target.value })} />
          </Field>
        </div>
        <small className="lp-muted">The AI still uses only your business knowledge: a version changes the angle and style of the opening, never the facts or the rules.</small>
        {restarts ? <TplAlert tone="amber">Changing a version starts a new test: the counts start again from zero{stored.winner ? " and the picked version is cleared" : ""}.</TplAlert> : null}
        {problem ? <TplAlert tone="amber">{problem}</TplAlert> : null}
        <div className="wtp-row">
          <button type="button" className="btn accent" disabled={!dirty || Boolean(problem) || save.isPending} onClick={() => save.mutate({ enabled: draft.enabled, a: normIntro(draft.a), b: normIntro(draft.b) })}>
            {save.isPending ? "Saving…" : "Save first email test"}
          </button>
        </div>
      </div>
    </Card>
  );
}
