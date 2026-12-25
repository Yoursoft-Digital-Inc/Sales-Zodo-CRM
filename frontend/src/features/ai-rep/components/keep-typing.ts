// The Knowledge form keeps what is typed when the stored knowledge changes under it (for example when answering a
// question adds an FAQ): a part that was not edited takes the stored value, an edited part keeps what is typed.
import type { AiRepKnowledge } from "../types";

type Faq = NonNullable<AiRepKnowledge["faqs"]>[number];

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
export const same = (a: unknown, b: unknown) => stable(a) === stable(b);
const keyOf = (f: Faq) => f.question.trim().toLowerCase();

/** Typed FAQs, with the stored changes and deletions of rows that were not touched and the FAQs added since `before`. */
function mergeFaqs(typed: Faq[], before: Faq[], next: Faq[]): Faq[] {
  const rows = typed.flatMap((row) => {
    if (!before.some((f) => same(f, row))) return [row];
    // An untouched row follows what is stored: changed there, it changes here; deleted there, it goes.
    const stored = next.find((f) => keyOf(f) === keyOf(row));
    return stored ? [stored] : [];
  });
  const known = new Set([...before, ...typed].map(keyOf));
  return [...rows, ...next.filter((f) => !known.has(keyOf(f)))];
}

export function keepTyping(typed: AiRepKnowledge, before: AiRepKnowledge, next: AiRepKnowledge): AiRepKnowledge {
  if (same(before, next)) return typed;
  const keys = new Set([...Object.keys(typed), ...Object.keys(next)]) as Set<keyof AiRepKnowledge>;
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = same(typed[key], before[key]) ? next[key] : typed[key];
  if (!same(typed.faqs, before.faqs)) out.faqs = mergeFaqs(typed.faqs ?? [], before.faqs ?? [], next.faqs ?? []);
  return out as unknown as AiRepKnowledge;
}
