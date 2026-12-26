import http from 'http';
import { assertPublicUrl, privateAddress, robotsTxtAllows, safeGet } from '../../src/modules/ai-agent/lead-finder/safe-fetch';
import { pageText } from '../../src/modules/ai-rep/ai-rep.research';

describe('reading a page from outside', () => {
  it('knows every way to write an address that is not public', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '2002:7f00:1::', 'fd00::1', 'fe80::1%en0', 'fec0::1', 'not an address']) expect([a, privateAddress(a)]).toEqual([a, true]);
    for (const a of ['8.8.8.8', '172.32.0.1', '93.184.215.14', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect([a, privateAddress(a)]).toEqual([a, false]);
  });

  it('refuses a private address in a link, and at the moment of connecting', async () => {
    for (const url of ['http://[::ffff:127.0.0.1]/', 'http://127.0.0.1/', 'http://2130706433/', 'http://localhost/', 'http://a.internal/', 'ftp://example.com/', 'http://example.com:8080/']) await expect(assertPublicUrl(url)).rejects.toThrow();
    const hit = jest.fn();
    const server = http.createServer((_q, r) => { hit(); r.end('secret'); });
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
    await expect(safeGet(`http://[::ffff:127.0.0.1]:${(server.address() as { port: number }).port}/`)).rejects.toThrow();
    await new Promise((done) => { server.close(done); });
    expect(hit).not.toHaveBeenCalled();
  });

  it('reads the words, without scripts and markup', () => {
    expect(pageText('<title>Shah &amp; Co</title><meta name="description" content="A clinic"><style>x{}</style><SCRIPT>if (a<b) hack()</SCRIPT ><!-- <b>no</b> --><h1>Hello</h1><p>We care</p><iframe>no</iframe> bye')).toBe('Shah & Co A clinic Shah & Co Hello We care bye');
    expect(pageText('<svgx>kept</svgx>')).toBe('kept');
  });

  it('a hostile page or robots.txt costs almost no time', () => {
    const start = Date.now();
    for (const part of ['<', '<!--', '<script', '<script>', '<title', '<meta ', '<meta name="description"', '&a', 'href=']) pageText(part.repeat(600_000 / part.length));
    robotsTxtAllows(`User-agent: *\nDisallow: /${'*a'.repeat(500)}b`, [`/${'a'.repeat(5000)}`]);
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('robots.txt rules keep their meaning', () => {
    const rules = 'User-agent: *\nDisallow: /private\nDisallow: /*.php$\nDisallow: /a*b\nAllow: /private/open\nDisallow: /exact$';
    expect(robotsTxtAllows(rules, ['/', '/private/x', '/private/open/1', '/x.php', '/x.php?a', '/axxb/c', '/ax', '/exact', '/exact2'])).toEqual({ '/': true, '/private/x': false, '/private/open/1': true, '/x.php': false, '/x.php?a': true, '/axxb/c': false, '/ax': true, '/exact': false, '/exact2': true });
  });
});
