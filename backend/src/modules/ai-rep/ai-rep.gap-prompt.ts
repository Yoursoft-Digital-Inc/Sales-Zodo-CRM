// Phase 4 D4: the extra field the reply models fill while "questions the AI could not answer" is switched on. With the
// switch off nothing here is used, so the prompts and schemas are exactly as without it.

export const GAP_FIELD = 'unanswered_question';

export const GAP_INSTRUCTION =
  ' "unanswered_question" is the question they asked whose answer is not in the business knowledge, reworded in general terms ' +
  'with no names, companies, email addresses, phone numbers or other personal details, and nothing but the question itself. ' +
  'It is an empty string when the business knowledge answers what they asked, when they asked no question, and for discounts, ' +
  'contracts, complaints, legal matters, requests to talk to a person, or a topic in <never_say>.';

/** The JSON schema with the extra field. */
export function withGapField<T extends { properties: object; required: string[] }>(schema: T): T {
  return { ...schema, properties: { ...schema.properties, [GAP_FIELD]: { type: 'string' } }, required: [...schema.required, GAP_FIELD] };
}

/** The model's value, when there is one. */
export function gapAnswer(parsed: unknown): { unansweredQuestion?: string } {
  const value = (parsed as Record<string, unknown> | null)?.[GAP_FIELD];
  return typeof value === 'string' && value.trim() ? { unansweredQuestion: value.trim().slice(0, 1000) } : {};
}
