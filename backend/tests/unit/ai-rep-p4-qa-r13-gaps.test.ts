/**
 * QA round 13: re-check of D4 after the round 10 fixes. Expected values come from rules 5 and 6 of the plan: only the
 * same question joins (when unsure they stay separate), a lead's name and phone numbers do not stay in a question, and
 * dates and large round numbers do. Pure functions: no database, no model.
 */
import { gapCandidate, gapKey } from '../../src/modules/ai-rep/ai-rep.gaps';

const knowledge = { pitch: 'p', callToAction: 'c', products: [], neverSay: [] } as never;
const clean = (q: string, lead: Record<string, string> = {}) => gapCandidate(q, { knowledge, lead, reply: q });

describe('QA R13 D4: different questions keep different keys', () => {
  it.each([
    ['Do you ship to the US?', 'Do you ship?'],
    ['Do you offer IT support?', 'Do you offer support?'],
    ['How much storage does Premium have?', 'What does Premium storage cost?'],
    ['क्या आप दिन में सेवा देते हैं?', 'क्या आप दान में सेवा देते हैं?'],
    ['What is the monthly price of Premium?', 'What is the annual price of Premium?'],
    ['Do you have phone support?', 'Do you have email support?'],
    ['Do you work without internet?', 'Do you work with internet?'],
    ['Is setup not included?', 'Is setup included?'],
    ['Do you support C#?', 'Do you support C++?'],
    ['What does the Pro plan cost?', 'What does the Pro+ plan cost?'],
    ['Are you open in May?', 'Are you open?'],
    ['What does Plan A cost?', 'What does the plan cost?'],
    ['Can you call me?', 'Can I call you?'],
    ['Do you pay us for referrals?', 'Do we pay you for referrals?'],
    ['How do I cancel?', 'Can I cancel?'],
    ['do you ship to the us?', 'do you ship?'],
    ['Do you have version 2.5?', 'Do you have version 5.2?'],
  ])('%s is not %s', (a, b) => expect(gapKey(a)).not.toBe(gapKey(b)));
});

describe('QA R13 D4: phone numbers go, dates and large round numbers stay', () => {
  it.each([
    '+1 (416) 555-1000', '416-555-2000', '416.555.0100', '4165551000', '+91 98765 00000', '98765 43000', '1800 123 000', '1800-000-000', '+1 800 000 0000', '080 2345 6789', '555 5000',
    '416/555/0100', '416–555–0100', '416‑555‑0100', '600 123 000',
  ])('removes %s', (phone) => expect(clean(`Do you call ${phone} today?`)).toBe('Do you call today?'));

  it.each(['2026-01-15', '15.01.2026', '15-01-2026', '15/01/2026', '2024-2025', '1000000 records', '10 000 000 rows', '250000 contacts', '1,000,000 rows'])('keeps %s', (kept) =>
    expect(clean(`Do you handle ${kept} today?`)).toBe(`Do you handle ${kept} today?`),
  );
});

describe('QA R13 D4: the lead name', () => {
  it.each([
    [{ firstName: 'Jo', lastName: 'Price' }, 'What is the price of Premium?'],
    [{ firstName: 'Will', lastName: 'Page' }, 'Will the page editor work offline?'],
    [{ firstName: 'May', lastName: 'Banks' }, 'May we connect our banks?'],
  ])('%j keeps the ordinary words of %s', (lead, q) => expect(clean(q, lead)).toBe(q));

  it.each([
    [{ firstName: 'Sean', lastName: "O'Brien" }, "Can O'Brien get a demo?"],
    [{ firstName: 'Sean', lastName: "O'Brien" }, 'Can O’Brien get a demo?'],
    [{ firstName: 'Jo', lastName: 'Price' }, 'Can Mr. Price get a demo?'],
    [{ firstName: 'Jo', lastName: 'Price' }, 'Can Jo Price get a demo?'],
  ])('%j is not left in "%s"', (lead, q) => {
    const out = clean(q, lead) ?? '';
    for (const name of [lead.firstName, lead.lastName].filter((n) => n.length > 2)) expect(out.normalize('NFD').replace(/\p{M}|['’]/gu, '')).not.toMatch(new RegExp(`\\b${name.normalize('NFD').replace(/\p{M}|'/gu, '')}\\b`));
  });
});
