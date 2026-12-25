/**
 * QA 2 (round 12): taking our quoted email and footer out of a reply. The rules: nothing the person wrote may be removed,
 * and our footer's "Unsubscribe" must not reach the classifier. Our emails are built as the product builds them.
 * Tests named P4-R12-BUG-* are findings and fail until fixed.
 */
import { stripOurQuotes } from '../../src/modules/ai-rep/ai-rep.quotes';
import { emailHtmlToText } from '../../src/modules/ai-rep/ai-rep.email-text';
import { buildOutreachBody } from '../../src/modules/ai-agent/outreach.service';

const OURS = [
  'Hi Lena,',
  '',
  'I noticed Acme is growing its sales team, and keeping every follow-up on time gets harder as it does.',
  'Would a fifteen minute call next week suit you?',
  '',
  'If this is not for you, reply "please remove me from your list" and I will.',
  '',
  'Best,',
  'Sam',
].join('\n');
const sent = buildOutreachBody('tenant-1', 'lena@acme.test', OURS);
const texts = [sent.bodyText];
const lines = sent.bodyText.split('\n');
const marked = (mark = '> ') => lines.map((l) => `${mark}${l}`.trimEnd()).join('\n');
const HEADER = 'On Sat, 26 Dec 2026 at 09:14, Sam <sam@ours.test> wrote:';
const OUTLOOK = '________________________________\nFrom: Sam <sam@ours.test>\nSent: 26 December 2026 09:14\nTo: Lena\nSubject: Hello';
const strip = (text: string) => stripOurQuotes(text, texts);
const footerGone = (out: string) => expect(out).not.toMatch(/don.t want these emails|unsubscribe(:| ?[<\[(]| ?https?)/i);

describe('QA R12: what the person wrote is kept', () => {
  const cases: Array<[string, string, string]> = [
    ['above the quote', `STOP\n\n${HEADER}\n${marked()}`, 'STOP'],
    ['below the quote', `${HEADER}\n${marked()}\n\nstop`, 'stop'],
    ['the single word unsubscribe below an unmarked quote', `${OUTLOOK}\n\n${sent.bodyText}\n\nunsubscribe`, 'unsubscribe'],
    ['between quoted lines', `${HEADER}\n> Would a fifteen minute call next week suit you?\nNo. Please stop.\n> Best,\n> Sam`, 'No. Please stop.'],
    ['on the same line as a quoted question', '> Would a fifteen minute call next week suit you? No, stop emailing me', 'No, stop emailing me'],
    ['on the same line, unmarked quote', `${OUTLOOK}\nWould a fifteen minute call next week suit you? NO - remove me`, 'NO - remove me'],
    ['typed under an Outlook copy', `${OUTLOOK}\n\n${sent.bodyText}\n\nPlease do not email us again.`, 'Please do not email us again.'],
    ['a note above forwarded mail', `Who is this? Make it stop.\n\n---------- Forwarded message ---------\nFrom: Sam\n\n${sent.bodyText}`, 'Make it stop.'],
    ['a note below forwarded mail', `---------- Forwarded message ---------\nFrom: Sam\n\n${sent.bodyText}\n\nwe do not want this, stop`, 'we do not want this, stop'],
    ['German above a marked quote', `Bitte keine E-Mails mehr senden.\n\nAm 26.12.2026 um 09:14 schrieb Sam <sam@ours.test>:\n${marked()}`, 'Bitte keine E-Mails mehr senden.'],
    ['French below a marked quote', `Le 26 déc. 2026, Sam a écrit :\n${marked()}\n\nMerci de ne plus m'écrire.`, "Merci de ne plus m'écrire."],
    ['a signature drawn with bars', `ok stop now\n\n| Lena Roy\n| Acme\n\n${HEADER}\n${marked()}`, 'ok stop now'],
    ['their own address line and a From: line in the text', `From: next week on, nobody here reads these. Stop.\n\n${HEADER}\n${marked()}`, 'Stop.'],
  ];
  it.each(cases)('%s', (_name, reply, words) => {
    const out = strip(reply);
    expect(out).toContain(words);
    footerGone(out);
  });

  it('HTML only, the answer above a quoted copy', () => {
    const html = `<div>Please stop writing to me.</div><div><br></div><div class="gmail_quote"><div>${HEADER.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div><blockquote>${sent.bodyHtml}</blockquote></div>`;
    const out = strip(emailHtmlToText(html));
    expect(out).toContain('Please stop writing to me.');
    footerGone(out);
  });

  it('HTML only, an answer typed inside the quoted copy', () => {
    const html = `<div>${HEADER.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div><blockquote><p>Would a fifteen minute call next week suit you?</p><p style="color:red">No, take me off.</p>${sent.bodyHtml}</blockquote>`;
    const out = strip(emailHtmlToText(html));
    expect(out).toContain('No, take me off.');
    footerGone(out);
  });

  it('P4-R12-BUG-1: they answer under the quote with the very words we asked them to send', () => {
    expect(strip(`${HEADER}\n${marked()}\n\nPlease remove me from your list`)).toContain('Please remove me from your list');
  });
});

describe('QA R12: an indented line of their own', () => {
  it('P4-R12-BUG-3: HTML only, "unsubscribe" typed with the indent button is taken as our quote and removed', () => {
    expect(strip(emailHtmlToText('<div><blockquote style="margin-left:40px">unsubscribe</blockquote></div>'))).toContain('unsubscribe');
  });
});

describe('QA R12: our footer does not survive', () => {
  const url = /Unsubscribe: (\S+)/.exec(sent.bodyText)![1];
  const forms: Array<[string, string]> = [
    ['marked', `Sounds good\n\n${HEADER}\n${marked()}`],
    ['marked twice', `Sounds good\n\n${HEADER}\n${marked('>> ')}`],
    ['Outlook link form', `Sounds good\n\n${OUTLOOK}\nDon't want these emails? Unsubscribe<${url}>`],
    ['link in angle brackets', `Sounds good\n> Don't want these emails? Unsubscribe <${url}>`],
    ['curly apostrophe, no link', 'Sounds good\nDon’t want these emails? Unsubscribe'],
    ['rewrapped, marked', `Sounds good\n> Don't want these emails?\n> Unsubscribe:\n> ${url}`],
    ['rewrapped, under an English header', `Sounds good\n${OUTLOOK}\nDon't want these emails? Unsubscribe:\n${url}`],
  ];
  it.each(forms)('%s', (_name, reply) => {
    const out = strip(reply);
    expect(out).toContain('Sounds good');
    footerGone(out);
  });

  it('P4-R12-BUG-2: a German or French Outlook copy, rewrapped, keeps our "Unsubscribe" line', () => {
    for (const header of ['Von: Sam\nGesendet: 26.12.2026\nAn: Lena\nBetreff: Hello', 'De : Sam\nEnvoyé : 26/12/2026\nÀ : Lena\nObjet : Hello']) {
      footerGone(strip(`Sounds good\n\n${header}\nDon't want these emails?\nUnsubscribe:\n${url}`));
    }
  });

});
