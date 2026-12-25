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
/** An unmarked part of one of our lines counts as ours from this length (rewrapped quotes). */
const WRAPPED_MIN = 20;

export function stripOurQuotes(text: string, sent: string[]): string {
  const ourLines = new Set<string>();
  const whole: string[] = [];
  for (const body of sent) {
    const lines = String(body || '').split(/\r?\n/).map(plain).filter(Boolean);
    lines.forEach((l) => ourLines.add(l));
    whole.push(lines.join(' '));
  }
  const inOurs = (line: string) => whole.some((body) => body.includes(line));
  let quoted = false;
  return String(text || '')
    .split(/\r?\n/)
    .filter((raw) => {
      const line = plain(raw);
      const marked = /^\s*[>|]/.test(raw);
      if (!marked && QUOTE_START.test(line)) quoted = true;
      if (!line) return true;
      if (FOOTER.test(line)) return false;
      if (marked) return !inOurs(line);
      return !(quoted && (ourLines.has(line) || (line.length >= WRAPPED_MIN && inOurs(line))));
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
