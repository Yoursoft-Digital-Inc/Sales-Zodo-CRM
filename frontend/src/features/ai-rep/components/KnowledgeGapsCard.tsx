// Phase 4 D4: the questions the AI could not answer, on the Knowledge tab. Owner or admin only (the server checks it).
// The questions come from what leads wrote, so they are only ever shown as plain text.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardHead, Chip, Field, Modal, Segmented } from "@/components/planora/tpl/ui";
import { TplAlert, TplEmpty, TplLoading } from "@/pages/workspace-tpl/parts";
import { useToast } from "@/components/ui/use-toast";
import { aiRepApi } from "../services/ai-rep-service";
import { errorText } from "../ai-rep-format";
import type { AiRepGapStatus, AiRepKnowledgeGapView } from "../types";
import { aiRepKeys } from "./useAiRep";

const FILTERS = [
  { value: "OPEN", label: "Open" },
  { value: "ANSWERED", label: "Answered" },
  { value: "DISMISSED", label: "Dismissed" },
];

const EMPTY: Record<AiRepGapStatus, { title: string; body: string }> = {
  OPEN: { title: "No open questions", body: "A question shows here when the AI passes a lead to you because your business knowledge has no answer." },
  ANSWERED: { title: "Nothing answered yet", body: "Questions you answer here show in this list." },
  DISMISSED: { title: "Nothing dismissed", body: "Questions you dismiss show here, and you can restore them." },
};

const dayText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function AnswerModal({ gap, onClose }: { gap: AiRepKnowledgeGapView; onClose: () => void }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [question, setQuestion] = useState(gap.question);
  const [answer, setAnswer] = useState("");
  const save = useMutation({
    mutationFn: () => aiRepApi.answerGap(gap.id, { question: question.trim(), answer: answer.trim() }),
    onSuccess: () => {
      toast({ title: "Answer added to Common questions" });
      void client.invalidateQueries({ queryKey: aiRepKeys.all });
      onClose();
    },
    // The list may be out of date (answered by somebody else): read it again. What is typed stays.
    onError: () => void client.invalidateQueries({ queryKey: ["ai-rep", "gaps"] }),
  });
  const valid = Boolean(question.trim() && answer.trim());

  return (
    <Modal
      open
      onClose={onClose}
      dirty={Boolean(answer.trim()) || question !== gap.question}
      title="Answer this question"
      sub="The AI uses your answer for the next lead who asks"
      icon="note"
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>Cancel</button>
          <button type="button" className="btn accent" disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save answer"}</button>
        </>
      }
    >
      <div className="ai-rep-form">
        {save.isError ? <TplAlert>Could not save the answer. {errorText(save.error)}</TplAlert> : null}
        <Field label="Question" hint="You can reword it">
          <input className="input" value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} />
        </Field>
        <Field label="Your answer" hint={`${answer.length} of 1000`}>
          <textarea className="input" rows={5} value={answer} maxLength={1000} onChange={(e) => setAnswer(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function GapRow({ gap, onAnswer, onLeave }: { gap: AiRepKnowledgeGapView; onAnswer: () => void; onLeave: () => void }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const move = useMutation({
    mutationFn: (to: "dismiss" | "restore") => (to === "dismiss" ? aiRepApi.dismissGap(gap.id) : aiRepApi.restoreGap(gap.id)),
    onSuccess: (_d, to) => toast({ title: to === "dismiss" ? "Question dismissed" : "Question restored" }),
    onError: (error) => toast({ title: "Could not do that", description: errorText(error), variant: "destructive" }),
    onSettled: () => void client.invalidateQueries({ queryKey: ["ai-rep", "gaps"] }),
  });
  // Not disabled while saving: that would drop keyboard focus. A repeat press is ignored instead.
  const act = (to: "dismiss" | "restore") => {
    if (move.isPending) return;
    onLeave();
    move.mutate(to);
  };
  return (
    <li className="ai-rep-product wtp-box">
      <strong style={{ overflowWrap: "anywhere" }}>{gap.question}</strong>
      {gap.askedAgain ? <div><Chip tone="amber">Asked again after you answered</Chip></div> : null}
      <span className="wtp-muted">
        Asked {gap.timesAsked} {gap.timesAsked === 1 ? "time" : "times"} by {gap.leadCount} {gap.leadCount === 1 ? "lead" : "leads"} · last {dayText(gap.lastAskedAt)}
      </span>
      {gap.leads.length ? (
        <div className="wtp-row">
          {gap.leads.map((lead) => <Link key={lead.id} to={`/leads/${encodeURIComponent(lead.id)}`}>{lead.name}</Link>)}
        </div>
      ) : null}
      {gap.status === "OPEN" ? (
        <div className="wtp-row">
          <button type="button" className="btn accent sm" aria-label={`Answer: ${gap.question}`} onClick={onAnswer}>Answer</button>
          <button type="button" className="btn outline sm" aria-label={`Dismiss: ${gap.question}`} aria-busy={move.isPending} onClick={() => act("dismiss")}>Dismiss</button>
        </div>
      ) : null}
      {gap.status === "DISMISSED" ? (
        <div className="wtp-row">
          <button type="button" className="btn outline sm" aria-label={`Restore: ${gap.question}`} aria-busy={move.isPending} onClick={() => act("restore")}>Restore</button>
        </div>
      ) : null}
    </li>
  );
}

function GapsList() {
  const [status, setStatus] = useState<AiRepGapStatus>("OPEN");
  const [answering, setAnswering] = useState<AiRepKnowledgeGapView | null>(null);
  const query = useQuery({ queryKey: ["ai-rep", "gaps", status], queryFn: () => aiRepApi.gaps(status), retry: false });
  const data = query.data;

  // When a question leaves the list (answered, dismissed, restored), focus goes to the next one, else to the filter.
  const box = useRef<HTMLDivElement>(null);
  const leaving = useRef<{ id: string; index: number } | null>(null);
  useEffect(() => {
    const gone = leaving.current;
    if (!gone || !data || data.items.some((gap) => gap.id === gone.id)) return;
    leaving.current = null;
    const rows = box.current?.querySelectorAll("li") ?? [];
    const next = rows[Math.min(gone.index, rows.length - 1)]?.querySelector("button");
    (next ?? box.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
  }, [data]);

  return (
    <Card d={200} data-testid="knowledge-gaps">
      <CardHead title="Questions the AI could not answer" sub="Most asked first. Questions raised on calls are not included">
        {data ? <Chip tone={data.enabled ? "green" : "muted"}>{data.enabled ? "On" : "Off"}</Chip> : null}
      </CardHead>
      <div className="wtp-pad ai-rep-form" ref={box}>
        {data && !data.enabled ? <p className="lp-muted">Off. New questions are not collected. Switch on Collect unanswered questions in Settings, Limits and leads.</p> : null}
        <div><Segmented items={FILTERS} value={status} onChange={(v: AiRepGapStatus) => setStatus(v)} label="Which questions" /></div>
        {query.isLoading ? (
          <TplLoading label="Loading questions…" />
        ) : query.isError || !data ? (
          <TplAlert action={<button type="button" className="btn soft sm" onClick={() => void query.refetch()}>Try again</button>}>
            Could not load the questions. {errorText(query.error)}
          </TplAlert>
        ) : data.items.length === 0 ? (
          <TplEmpty icon="note" title={EMPTY[status].title} body={EMPTY[status].body} />
        ) : (
          <>
            <ul className="ai-rep-rows" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {data.items.map((gap, index) => (
                <GapRow
                  key={gap.id}
                  gap={gap}
                  onLeave={() => { leaving.current = { id: gap.id, index }; }}
                  onAnswer={() => { leaving.current = { id: gap.id, index }; setAnswering(gap); }}
                />
              ))}
            </ul>
            {data.total > data.items.length ? <small>Showing the {data.items.length} most asked of {data.total}.</small> : null}
          </>
        )}
        <small>Your answer is added to Common questions below. It is not sent to the leads who asked: they are already with you, so open them from here.</small>
      </div>
      {answering ? <AnswerModal gap={answering} onClose={() => setAnswering(null)} /> : null}
    </Card>
  );
}

export function KnowledgeGapsCard({ isAdmin }: { isAdmin: boolean }) {
  if (isAdmin) return <GapsList />;
  return (
    <Card d={200} data-testid="knowledge-gaps">
      <CardHead title="Questions the AI could not answer" sub="Questions passed to a person because the business knowledge has no answer" />
      <div className="wtp-pad"><p className="lp-muted">Only an owner or admin can see and answer these.</p></div>
    </Card>
  );
}
