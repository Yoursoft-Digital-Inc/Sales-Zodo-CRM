import { useEffect, useRef, useState } from "react";
import { Card, CardHead, Field, Segmented } from "@/components/planora/tpl/ui";
import { Icon, TplAlert, TplLoading } from "@/pages/workspace-tpl/parts";
import { usePermissionSnapshot } from "@/hooks/usePermissionAccess";
import { aiRepApi } from "../services/ai-rep-service";
import { cleanKnowledge, errorText, knowledgeIncomplete, knowledgeMissing, missingText } from "../ai-rep-format";
import type { AiRepKnowledge, AiRepProduct } from "../types";
import { useAiRepAction, useAiRepSettings } from "./useAiRep";
import { FieldGroup } from "./FieldGroup";
import { KnowledgeGapsCard } from "./KnowledgeGapsCard";
import { keepTyping, same } from "./keep-typing";
import { useReportDirty } from "./dirty";

const EMPTY_PRODUCT: AiRepProduct = { name: "", description: "" };

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn outline sm" aria-label={label} onClick={onClick}>
      <Icon name="trash" size={14} />
    </button>
  );
}

function StringList({ label, hint, items, max, maxLength, onChange, placeholder }: { label: string; hint?: string; items: string[]; max: number; maxLength: number; onChange: (next: string[]) => void; placeholder?: string }) {
  return (
    <FieldGroup label={label} hint={hint}>
      <div className="ai-rep-rows">
        {items.map((value, i) => (
          <div className="ai-rep-row" key={i}>
            <input className="input" aria-label={`${label} ${i + 1}`} value={value} placeholder={placeholder} maxLength={maxLength} onChange={(e) => onChange(items.map((v, j) => (j === i ? e.target.value : v)))} />
            <RemoveButton label={`Remove ${label.toLowerCase()} ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div>
          <button type="button" className="btn soft sm" disabled={items.length >= max} onClick={() => onChange([...items, ""])}>
            <Icon name="plus" size={14} /> Add
          </button>
        </div>
      </div>
    </FieldGroup>
  );
}

export function KnowledgeTab() {
  const query = useAiRepSettings();
  const { isOwnerOrAdmin } = usePermissionSnapshot();
  const [k, setK] = useState<AiRepKnowledge | null>(null);
  const settings = query.data?.settings;
  // The stored knowledge the form is based on. Answering a question below adds an FAQ and reads the settings again:
  // that must not throw away what is typed here and not saved.
  const base = useRef<AiRepKnowledge | null>(null);
  useEffect(() => {
    if (!settings) return;
    const before = base.current;
    base.current = settings.knowledge;
    setK((current) => (current && before ? keepTyping(current, before, settings.knowledge) : settings.knowledge));
  }, [settings]);

  // After a save the form shows what was stored.
  const showSaved = (saved?: { knowledge: AiRepKnowledge }) => {
    if (!saved?.knowledge) return;
    base.current = saved.knowledge;
    setK(saved.knowledge);
  };

  const save = useAiRepAction(
    (knowledge: AiRepKnowledge) => aiRepApi.updateSettings({ knowledge, knowledgeFaqsSeen: (base.current?.faqs ?? []).map((f) => f.question) }),
    "Knowledge saved",
    { failed: "Could not save the knowledge" },
  );

  useReportDirty("knowledge", Boolean(isOwnerOrAdmin && k && settings && !same(cleanKnowledge(k), cleanKnowledge(settings.knowledge))));

  if (query.isLoading || !k) {
    return query.isError ? (
      <TplAlert action={<button type="button" className="btn soft sm" onClick={() => void query.refetch()}>Try again</button>}>
        Could not load the knowledge. {errorText(query.error)}
      </TplAlert>
    ) : (
      <TplLoading label="Loading knowledge…" />
    );
  }

  const readOnly = !isOwnerOrAdmin;
  const missing = knowledgeMissing(k);
  const incomplete = knowledgeIncomplete(k);
  const suggestions = query.data?.suggestedProducts ?? [];
  const products = k.products ?? [];
  const patch = (next: Partial<AiRepKnowledge>) => setK({ ...k, ...next });
  const setProduct = (i: number, next: Partial<AiRepProduct>) => patch({ products: products.map((p, j) => (j === i ? { ...p, ...next } : p)) });

  return (
    <div className="wtp-stack ai-rep-knowledge">
      {readOnly ? <TplAlert tone="accent">Only an owner or admin can change the business knowledge. You can read it here.</TplAlert> : null}
      {missing.length ? <TplAlert tone="amber">{missingText(missing)} AI Sales Rep cannot be switched on until these are filled in.</TplAlert> : <div className="ai-rep-ready"><TplAlert tone="green">The business knowledge is ready.</TplAlert></div>}

      {settings?.knowledgeGapsEnabled !== undefined ? <KnowledgeGapsCard isAdmin={isOwnerOrAdmin} /> : null}

      <Card d={200}>
        <CardHead title="Your business" sub="The AI states only what is written here and in your CRM" />
        <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
          <Field label="Pitch" hint={`Two or three sentences about what you do. ${k.pitch.length} of 600`}>
            <textarea className="input" rows={3} maxLength={600} value={k.pitch} onChange={(e) => patch({ pitch: e.target.value })} />
          </Field>
          <Field label="How you deliver (optional)" hint="The steps from the order to the result, how long they take and what the customer has to do">
            <textarea className="input" rows={3} maxLength={1000} value={k.delivery ?? ""} onChange={(e) => patch({ delivery: e.target.value })} />
          </Field>
          <Field label="How it saves customers time and money (optional)" hint="Only write figures you can prove. The AI uses no other numbers">
            <textarea className="input" rows={3} maxLength={1000} value={k.value ?? ""} onChange={(e) => patch({ value: e.target.value })} />
          </Field>
          <Field label="What should the lead do next?" hint="For example: a 15-minute call">
            <input className="input" maxLength={160} value={k.callToAction} onChange={(e) => patch({ callToAction: e.target.value })} />
          </Field>
          <div className="ai-rep-grid">
            <Field label="Booking link (optional)" hint="Must start with https://">
              <input className="input" type="url" maxLength={500} value={k.bookingLink ?? ""} onChange={(e) => patch({ bookingLink: e.target.value })} placeholder="https://" />
            </Field>
            <FieldGroup label="Tone">
              <Segmented
                items={[{ value: "friendly", label: "Friendly" }, { value: "formal", label: "Formal" }]}
                value={k.tone ?? "friendly"}
                onChange={(v: "friendly" | "formal") => patch({ tone: v })}
                label="Tone"
              />
            </FieldGroup>
          </div>
        </fieldset>
      </Card>

      <Card d={260}>
        <CardHead title="Products and services" sub="One to twenty. The AI picks the best fit for each lead">
          {!readOnly && suggestions.length > 0 ? (
            <button type="button" className="btn soft sm" onClick={() => patch({ products: suggestions.slice(0, 20) })}>Use my services list</button>
          ) : null}
        </CardHead>
        <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
          {products.length === 0 ? <p className="wtp-muted">No products yet. Add one{suggestions.length ? ", or use your services list" : ""}.</p> : null}
          {products.map((p, i) => (
            <div className="ai-rep-product wtp-box" key={i}>
              <div className="ai-rep-row">
                <input className="input" aria-label={`Product ${i + 1} name`} placeholder="Name" maxLength={80} value={p.name} onChange={(e) => setProduct(i, { name: e.target.value })} />
                <RemoveButton label={`Remove product ${i + 1}`} onClick={() => patch({ products: products.filter((_, j) => j !== i) })} />
              </div>
              <textarea className="input" aria-label={`Product ${i + 1} description`} rows={2} placeholder="What it is" maxLength={500} value={p.description} onChange={(e) => setProduct(i, { description: e.target.value })} />
              <div className="ai-rep-grid">
                <input className="input" aria-label={`Product ${i + 1} ideal for`} placeholder="Ideal for (optional)" maxLength={300} value={p.idealFor ?? ""} onChange={(e) => setProduct(i, { idealFor: e.target.value })} />
                <input className="input" aria-label={`Product ${i + 1} price`} placeholder="Price, e.g. from $1,200 (optional)" maxLength={120} value={p.price ?? ""} onChange={(e) => setProduct(i, { price: e.target.value })} />
              </div>
              <StringList label="Benefits" items={p.benefits ?? []} max={6} maxLength={160} onChange={(benefits) => setProduct(i, { benefits })} placeholder="A benefit" />
            </div>
          ))}
          <div>
            <button type="button" className="btn soft sm" disabled={products.length >= 20} onClick={() => patch({ products: [...products, { ...EMPTY_PRODUCT }] })}>
              <Icon name="plus" size={14} /> Add product
            </button>
          </div>
        </fieldset>
      </Card>

      <Card d={320}>
        <CardHead title="Offers, questions and limits" sub="Optional, but they make the emails and answers better" />
        <fieldset className="wtp-pad ai-rep-form" disabled={readOnly}>
          <StringList label="Offers" hint="Up to 5" items={k.offers ?? []} max={5} maxLength={240} onChange={(offers) => patch({ offers })} placeholder="For example: free site visit this month" />

          <FieldGroup label="Common questions" hint="Up to 40. The AI answers a lead's question only from these">
            <div className="ai-rep-rows">
              {(k.faqs ?? []).map((f, i) => (
                <div className="ai-rep-product wtp-box" key={i}>
                  <div className="ai-rep-row">
                    <input className="input" aria-label={`Question ${i + 1}`} placeholder="Question" maxLength={300} value={f.question} onChange={(e) => patch({ faqs: (k.faqs ?? []).map((x, j) => (j === i ? { ...x, question: e.target.value } : x)) })} />
                    <RemoveButton label={`Remove question ${i + 1}`} onClick={() => patch({ faqs: (k.faqs ?? []).filter((_, j) => j !== i) })} />
                  </div>
                  <textarea className="input" aria-label={`Answer ${i + 1}`} rows={2} placeholder="Answer" maxLength={1000} value={f.answer} onChange={(e) => patch({ faqs: (k.faqs ?? []).map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} />
                </div>
              ))}
              <div><button type="button" className="btn soft sm" disabled={(k.faqs ?? []).length >= 40} onClick={() => patch({ faqs: [...(k.faqs ?? []), { question: "", answer: "" }] })}><Icon name="plus" size={14} /> Add question</button></div>
            </div>
          </FieldGroup>

          <FieldGroup label="Objections" hint="Up to 20. What leads push back on, and your answer">
            <div className="ai-rep-rows">
              {(k.objections ?? []).map((o, i) => (
                <div className="ai-rep-product wtp-box" key={i}>
                  <div className="ai-rep-row">
                    <input className="input" aria-label={`Objection ${i + 1}`} placeholder="For example: too expensive" maxLength={300} value={o.objection} onChange={(e) => patch({ objections: (k.objections ?? []).map((x, j) => (j === i ? { ...x, objection: e.target.value } : x)) })} />
                    <RemoveButton label={`Remove objection ${i + 1}`} onClick={() => patch({ objections: (k.objections ?? []).filter((_, j) => j !== i) })} />
                  </div>
                  <textarea className="input" aria-label={`Objection answer ${i + 1}`} rows={2} placeholder="Your answer" maxLength={1000} value={o.answer} onChange={(e) => patch({ objections: (k.objections ?? []).map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} />
                </div>
              ))}
              <div><button type="button" className="btn soft sm" disabled={(k.objections ?? []).length >= 20} onClick={() => patch({ objections: [...(k.objections ?? []), { objection: "", answer: "" }] })}><Icon name="plus" size={14} /> Add objection</button></div>
            </div>
          </FieldGroup>

          <StringList label="Never answer these" hint="Topics the AI must hand to a person, up to 15. For example: legal advice" items={k.neverSay ?? []} max={15} maxLength={200} onChange={(neverSay) => patch({ neverSay })} placeholder="A topic" />
        </fieldset>
        {!readOnly ? (
          <div className="wtp-pad wtp-row ai-rep-save">
            <button type="button" className="btn accent" disabled={save.isPending || incomplete.length > 0} onClick={() => save.mutate(cleanKnowledge(k), { onSuccess: showSaved })}>{save.isPending ? "Saving…" : "Save knowledge"}</button>
            {incomplete.length ? <span className="wtp-muted" role="alert">Finish or remove these rows to save: {incomplete.join(", ")}.</span> : null}
            {missing.length ? <span className="wtp-muted">{missingText(missing)}</span> : null}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
