/**
 * QA (Phase 4 round 5, units): the link remover for guest text (stripLinks) after fixes round 5 (ba25ca77).
 * Verifies P4-R4-BUG-1 (bracketed IPv6 and other scheme addresses) and P4-R4-BUG-2 (numbers with a slash) and probes
 * the edges around both. Tests named P4-R5-BUG-* are new findings and are expected to fail until fixed.
 */
import { stripLinks } from '../../src/modules/ai-rep/booking/texts';

const changed = (inputs: string[]) => inputs.filter((t) => stripLinks(t) !== t).map((t) => `${JSON.stringify(t)} -> ${JSON.stringify(stripLinks(t))}`);

describe('QA P4 R5: P4-R4-BUG-1 verified (scheme addresses with any host)', () => {
  it.each([
    ['see http://[::1]/x now', 'see now'],
    ['see http://[2001:db8::1]:8080/a?b=1 now', 'see now'],
    ['see https://[fe80::1%25en0]/ now', 'see now'],
    ['http://[::ffff:192.168.0.1]/', ''],
    ['HTTP://[::1]', ''],
    ['HtTpS://[::1]:443', ''],
    ['see hxxp://[::1]/x now', 'see now'],
    ['see http:\\\\[::1]\\x now', 'see now'],
    ['see ｈｔｔｐ：／／[::1]/x now', 'see now'],
    ['see http://user:pw@[::1]/ now', 'see now'],
    ['see http://[::1]', 'see'],
    ['wss://[::1]/sock now', 'now'],
    ['x http://[::1]/x y http://[::2]/z w', 'x y w'],
    ['see http://1.2.3.4/x now', 'see now'],
    ['see 1.2.3.4/x now', 'see now'],
    ['see http://localhost/x now', 'see now'],
    ['see http://intranet now', 'see now'],
    ['ftp://files/x', ''],
    ['javascript://x%0aalert(1)', ''],
    ['see mailto:a@b.com now', 'see now'],
  ])('%s -> %s', (input, expected) => {
    expect(stripLinks(input)).toBe(expected);
  });
  it('nothing of an IPv6 or IPv4 host survives', () => {
    const inputs = ['http://[::1]/x', 'https://[2001:db8::1]:8080/x', 'http://[fe80::1]', 'http://10.0.0.1:3000/a'].map((t) => `a ${t} b`);
    expect(inputs.filter((t) => /::|2001|fe80|10\.0|\/a\b|\/x\b/.test(stripLinks(t)))).toEqual([]);
  });
});

describe('QA P4 R5: P4-R4-BUG-2 verified (prices and fractions with a slash are kept)', () => {
  const keep = [
    'Budget is $1.50/seat', 'rated 4.5/5', 'about 1.5/2 hours', 'moving from 2.0/3.0 soon', 'scored 9.30/10', '$1,500/month', '$12.99/mo per user',
    'price 1.50/seat/month', '1.50/seat and 2.00/seat', '€1.50/Sitz', '₹1,500.00/seat', '12.5%/yr', '3/4 cup', '24/7 support', '50/50 split', '10.5/11.0/12.0',
    '1.2.3/4', '2.0.1/2.0.2', '1.50/50.1', 'Q1/Q2 2027', 'and/or', 'Dr./Mr.', 'time: 10:30 works', 'ratio 1:2', 'note: //comment',
    // Not whole IPv4 addresses: kept.
    '1.2.3.4.5/x', '256.1.1.1/x', '999.999.999.999/path', 'see 1.2.3.4.5 now',
  ];
  it.each(keep)('"%s" is kept exactly', (text) => {
    expect(stripLinks(text)).toBe(text);
  });
  it('a price next to a real address keeps the price and drops the address', () => {
    expect(stripLinks('see 1.50/evil.com now')).toBe('see 1.50 now');
    expect(stripLinks('see evil.com/1.50 now')).toBe('see now');
  });
  it('whole IPv4 addresses before a path are still removed', () => {
    expect(changed(['1.2.3.4/x', '0.0.0.0/x', '255.255.255.255/x', '1.2.3.04/x']).length).toBe(4);
  });
});

describe('QA P4 R5: new findings', () => {
  it('P4-R5-BUG-1: numbers with a unit or a version letter before a slash are erased ("v2.0/v3.0", "$2.5k/month", "1.5M/yr", "4.5h/week", "3.5GB/s", "1.5hrs/day", "U.S./Canada")', () => {
    const lost = changed([
      'moving from v2.0/v3.0 soon', 'Budget $2.5k/month', 'about 1.5M/yr', 'roughly 4.5h/week', 'up to 3.5GB/s', 'approx 1.5hrs/day', '2.5x/day', 'U.S./Canada offices', 'ver 2.5b/3.0b',
    ]);
    expect(lost).toEqual([]);
  });
  it('P4-R5-BUG-2: a one-slash scheme with a bracketed IPv6 host ("http:/[::1]/x") is kept, although one-slash schemes with a name are removed', () => {
    expect(stripLinks('see http:/evil.com/x now')).toBe('see now'); // the one-slash form is handled for names
    expect(stripLinks('see http:/[::1]/x now')).not.toMatch(/::1|http/);
  });
});
