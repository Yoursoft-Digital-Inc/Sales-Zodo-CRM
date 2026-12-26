/**
 * QA 2 (round 7): criteria F1 and F2 for the link remover (stripLinks) on guest text.
 * F1: prices, units, versions and abbreviations with a slash are kept exactly.
 * F2: every bracketed IPv6 and one-slash link form is removed; long hostile text stays under 1 second.
 */
import { stripLinks } from '../../src/modules/ai-rep/booking/texts';

describe('QA R7 F1: kept exactly', () => {
  it.each([
    'v2.0/v3.0', '$2.5k/month', '3.5GB/s', 'U.S./Canada', 'moving from v2.0/v3.0 soon', 'Budget $2.5k/month', 'about 1.5M/yr', '4.5h/week', '1.5hrs/day', '2.5x/day',
    'ver 2.5b/3.0b', '₹2.5L/month', '€3.5k/yr', 'e.g./i.e.', 'U.K./E.U. offices', '$1.50/seat', 'rated 4.5/5', 'Budget:/month', 'Plan A: [1] / [2]', 'meet [10:30:00] ok',
  ])('%s', (text) => {
    expect(stripLinks(text)).toBe(text);
  });
});

describe('QA R7 F2: removed', () => {
  const hosts = ['[::1]', '[::]', '[2001:db8::1]', '[fe80::1%25en0]', '[::ffff:192.168.0.1]', '[1:2:3:4:5:6:7:8]', '[2001:DB8:0:0:0:0:0:1]', '[0:0:0:0:0:ffff:1.2.3.4]'];
  const prefixes = ['', 'http://', 'https://', 'http:/', 'https:/', 'http:', 'http:\\', 'http:\\\\', 'ftp:/', 'hxxp:/', 'HTTP:/', 'ws:/'];
  const forms = hosts.flatMap((h) => prefixes.flatMap((p) => [`${p}${h}/x`, `${p}${h}`, `${p}${h}:8080/x?y=1`]));
  it(`all ${forms.length} IPv6 forms leave nothing behind`, () => {
    const left = forms.filter((f) => stripLinks(`see ${f} now`) !== 'see now').map((f) => `${f} -> ${stripLinks(`see ${f} now`)}`);
    expect(left).toEqual([]);
  });

  it.each(['http:/evil.com/x', 'http:/intranet/x', 'https:/1.2.3.4/x', 'http://[::1]/x', '1.2.3.4:8080/x', 'evil.example/path', 'пример.рф/путь'])('%s', (f) => {
    expect(stripLinks(`see ${f} now`)).toBe('see now');
  });

  it('a host written with its final dot before a path is still removed', () => {
    expect(stripLinks('see evil.com./login now')).toBe('see now');
    expect(stripLinks('see bank.example./reset now')).toBe('see now');
  });

  const n = 200_000;
  it.each([
    ['brackets', '['.repeat(n)],
    ['open IPv6', '[:'.repeat(n / 2)],
    ['colons in brackets', `[${':'.repeat(n)}]`],
    ['scheme then slashes', `http:${'/'.repeat(n)}`],
    ['scheme repeated', 'http:/'.repeat(n / 6)],
    ['prefix repeated', 'ab:'.repeat(n / 3)],
    ['digits and dots', '1.'.repeat(n / 2)],
    ['dots and slashes', 'a./'.repeat(n / 3)],
    ['long word', 'a'.repeat(n)],
    ['ipv4 ports', '1.2.3.4:1'.repeat(n / 9)],
    ['many IPv6', 'http:/[::1]/x '.repeat(n / 14)],
  ])('hostile text (%s, 200k characters) takes under 1 second', (_name, text) => {
    const started = Date.now();
    stripLinks(text);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
