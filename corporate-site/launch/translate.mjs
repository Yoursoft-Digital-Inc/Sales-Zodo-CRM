// Turns a finished English page into another language, using a list of "English text": "translation".
// Text is looked up one block at a time (a heading, a paragraph, a list item). Tags inside a block are
// written as <1>…</1> in the list, so a translator sees only words and where a link or bold part sits.
const INLINE = "a|b|em|strong|small|span|br|i|time";
const HIDDEN = /<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/g;
const LETTERS = /\p{L}{2}/u;
const READ_ALOUD = /\s(aria-label|alt|placeholder|title|data-text|data-lane)="([^"]*)"/g;

export function translator(list) {
  const missing = new Set(), used = new Set();
  const look = (text) => {
    if (!LETTERS.test(text.replace(/<[^>]*>/g, ""))) return text;
    if (Object.hasOwn(list, text)) { used.add(text); return list[text]; }
    missing.add(text);
    return text;
  };
  const block = (chunk) => {
    const tags = [], open = [];
    const key = chunk.replace(/\u0001(\d+)\u0001|<(\/?)([a-z]+)[^>]*>/g, (tag, hidden, close) => {
      if (hidden) { tags.push([tag]); return `<${tags.length}/>`; }
      if (close) { const n = open.pop(); if (!n) return tag; tags[n - 1].push(tag); return `</${n}>`; }
      tags.push([tag]);
      if (/^<br/.test(tag)) return `<${tags.length}/>`;
      open.push(tags.length);
      return `<${tags.length}>`;
    });
    const [, before, text, after] = key.match(/^(\s*)([\s\S]*?)(\s*)$/);
    // A block that is one tagged phrase is looked up without the tags around it.
    const whole = text.match(/^((?:<\d+\/?>\s*)*)([\s\S]*?)((?:\s*<\/?\d+\/?>)*)$/);
    const alone = whole && !/<\/?\d+\/?>/.test(whole[2]);
    const done = alone ? whole[1] + look(whole[2].replace(/\s+/g, " ")) + whole[3] : look(text.replace(/\s+/g, " "));
    return before + done.replace(/<(\/?)(\d+)(\/?)>/g, (tag, close, n) => tags[n - 1]?.[close ? 1 : 0] ?? tag) + after;
  };
  const page = (html) => {
    const kept = [];
    const plain = html.replace(HIDDEN, (match) => `\u0001${kept.push(match) - 1}\u0001`);
    return plain.split(new RegExp(`(<(?!/?(?:${INLINE})\\b)[^>]+>)`)).map((part) => (part.startsWith("<") && !new RegExp(`^</?(?:${INLINE})\\b`).test(part) ? part : block(part))).join("")
      .replace(READ_ALOUD, (match, name, value) => ` ${name}="${look(value)}"`)
      .replace(/\u0001(\d+)\u0001/g, (match, n) => kept[n]);
  };
  return { page, text: look, missing, used };
}
