/** Phase 4 fixes round 6: the link remover keeps numbers with a unit or version letter before a slash, and removes one-slash, schemeless IPv6 and IPv4 with a port. */
import { stripLinks } from '../../src/modules/ai-rep/booking/texts';

describe('stripLinks round 6', () => {
  it.each([
    'moving from v2.0/v3.0 soon', 'Budget $2.5k/month', 'about 1.5M/yr', '4.5h/week', '3.5GB/s', '1.5hrs/day', '2.5x/day', 'U.S./Canada offices',
    '$1.50-2.50/seat', 'open 9.30am/10.30am', 'e.g./i.e.', 'Budget:/month', 'note [10:30:00] ok', 'list[1:2] ok', 'room [a:b]', '1.2.3.4:123456/x', '300.1.1.1:80/x',
  ])('keeps "%s"', (t) => {
    expect(stripLinks(t)).toBe(t);
  });
  it.each([
    'http:/[::1]/x', 'http:[::1]/x', '[::1]/x', '[2001:db8::1]:8080/x', '[fe80::1%25en0]/x', '[1:2:3:4:5:6:7:8]/x', '[0:0:0:0:0:ffff:1.2.3.4]/x', 'http:/intranet/x',
    'http:/1.2.3.4/x', 'hxxps:/intranet', 'http:\\intranet\\x', '1.2.3.4:8080/x', '1.2.3.4/x', 'evil.example/x', 'evil.пример/x', 'evil.xn--p1ai/x', 'v2.evil.example/x',
  ])('removes "%s"', (t) => {
    expect(stripLinks(`see ${t} now`)).toBe('see now');
  });
  it('stays linear on long hostile text', () => {
    const started = Date.now();
    for (const unit of ['[', '[::', 'http:', 'http:/', 'ab:/[', '1.2.3.4:', '1.', 'a.', '[::%']) stripLinks(unit.repeat(4000));
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
