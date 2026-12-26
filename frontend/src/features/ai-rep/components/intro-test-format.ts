// Phase 4 D2: small helpers for the first email test settings card.

export const INTRO_TEXT_MAX = 500;
export const introTestKey = ["ai-rep", "intro-test"] as const;

/** The text as the server stores it: one line, spaces collapsed. */
export const normIntro = (v: string) => v.replace(/\s+/g, " ").trim();

/** Why the draft cannot be saved, or null when it can. */
export function introProblem(d: { enabled: boolean; a: string; b: string }): string | null {
  const a = normIntro(d.a);
  const b = normIntro(d.b);
  if (a.length > INTRO_TEXT_MAX || b.length > INTRO_TEXT_MAX) return `Each version can be at most ${INTRO_TEXT_MAX} characters.`;
  if (!d.enabled) return null;
  if (!a || !b) return "Write both versions before switching the test on.";
  if (a.toLowerCase() === b.toLowerCase()) return "The two versions must be different.";
  return null;
}
