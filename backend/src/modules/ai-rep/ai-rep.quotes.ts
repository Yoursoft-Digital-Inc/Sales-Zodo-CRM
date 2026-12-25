// Takes our own quoted email and unsubscribe footer out of a reply before it is classified: a real model may read the word
// "Unsubscribe" in the quote as the sender's wish. Only text that matches what we sent is removed; whatever the person
// wrote above, below or between the quotes stays.

/** Compared without quote marks, curly quotes, extra spaces or case. */
const plain = (line: string) =>
  line
    .replace(/^[\s>|]+/, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Our footer, however a mail client writes its link. */
const FOOTER = /^don't want these emails\? ?(unsubscribe( ?[:<(\[]? ?https?:\/\/\S+?[>)\]]?)?|reply "?unsubscribe"? and we will stop\.?)$/;
/** Where a client starts the copy of an earlier email when it does not mark each line. */
const QUOTE_START = /^(on .{3,200} wrote:|-{3,} ?original message ?-{3,}|_{10,}|from: .+)$/;
/** A part of one of our lines counts as ours only from this length (rewrapped quotes). */
const WRAPPED_MIN = 20;
/** Words a request to stop could use. Such a line is taken for ours only together with a neighbouring line of ours. */
const COULD_STOP = /unsubscri|opt.?out|\b(stop|remove|cancel|delete|spam|quit|leave|enough|never|no|not|don't|abmelden|abbestellen|keine?|nicht|d[\u00e9e]sabonner|arr[\u00eae]tez?|plus|ne)\b/;

/**
 * The lines of our footer where a mail client wrapped it: it starts with our question and, joined, is exactly the footer with
 * its link or its "we will stop".
 */
function wrappedFooter(lines: string[]): Set<number> {
  const found = new Set<number>();
  lines.forEach((line, i) => {
    if (!line.startsWith("don't want these emails?")) return;
    const taken = [i];
    let joined = line;
    for (let j = i + 1; j < lines.length && taken.length < 4; j++) {
      if (!lines[j]) continue;
      taken.push(j);
      joined += ` ${lines[j]}`;
      if (/https?:\/\/|we will stop/.test(joined) && FOOTER.test(joined)) {
        taken.forEach((index) => found.add(index));
        return;
      }
    }
  });
  return found;
}

export function stripOurQuotes(text: string, sent: string[]): string {
  const ourLines = new Set<string>();
  const whole: string[] = [];
  for (const body of sent) {
    const lines = String(body || '').split(/\r?\n/).map(plain).filter(Boolean);
    lines.forEach((l) => ourLines.add(l));
    whole.push(lines.join(' '));
  }
  const inOurs = (line: string) => whole.some((body) => body.includes(line));
  const raws = String(text || '').split(/\r?\n/);
  const lines = raws.map(plain);
  const footer = wrappedFooter(lines);
  const written = lines.map((line, i) => (line ? i : -1)).filter((i) => i >= 0);
  /** Do this line and the one before or after it stand together in one of our emails? */
  const inBlock = (i: number) => {
    const at = written.indexOf(i);
    const before = written[at - 1];
    const next = written[at + 1];
    return (before !== undefined && inOurs(`${lines[before]} ${lines[i]}`)) || (next !== undefined && inOurs(`${lines[i]} ${lines[next]}`));
  };
  let quoted = false;
  return raws
    .filter((raw, i) => {
      const line = lines[i];
      const marked = /^\s*[>|]/.test(raw);
      if (!marked && QUOTE_START.test(line)) quoted = true;
      if (!line) return true;
      if (FOOTER.test(line) || footer.has(i)) return false;
      // When unsure, the line stays: a lost request to stop is worse than a quoted line left in.
      if (!marked && !quoted) return true;
      const full = ourLines.has(line);
      if (!full && !(line.length >= WRAPPED_MIN && inOurs(line))) return true;
      return COULD_STOP.test(line) && !inBlock(i);
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
