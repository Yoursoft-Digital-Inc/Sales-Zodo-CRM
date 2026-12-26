import express, { Request } from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import { aiRateLimiter, leadWebhookRateLimiter, publicWriteRateLimiter } from '../../src/common/middleware/rateLimiter.middleware';
import { loadShed } from '../../src/common/middleware/load-shed.middleware';

const servers: http.Server[] = [];
async function start(app: express.Application): Promise<string> {
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterAll(() => servers.forEach((server) => server.close()));

const statuses = async (count: number, send: () => Promise<Response>) => {
  const seen: number[] = [];
  for (let i = 0; i < count; i += 1) seen.push((await send()).status);
  return seen;
};

describe('limits on public and paid endpoints', () => {
  it('stops a bot that keeps submitting a public form', async () => {
    const app = express();
    app.post('/submit', publicWriteRateLimiter, (_req, res) => { res.sendStatus(201); });
    const url = await start(app);
    const seen = await statuses(42, () => fetch(`${url}/submit`, { method: 'POST' }));
    expect(seen.slice(0, 40).every((status) => status === 201)).toBe(true);
    expect(seen.slice(40)).toEqual([429, 429]);
  });

  it('counts lead webhooks per source', async () => {
    const app = express();
    app.post('/:sourceId', leadWebhookRateLimiter, (_req, res) => { res.sendStatus(202); });
    const url = await start(app);
    const seen = await statuses(301, () => fetch(`${url}/busy`, { method: 'POST' }));
    expect(seen[299]).toBe(202);
    expect(seen[300]).toBe(429);
    expect((await fetch(`${url}/quiet`, { method: 'POST' })).status).toBe(202);
  });

  it('limits AI requests per user and leaves reading alone', async () => {
    const app = express();
    app.use((req: Request, _res, next) => {
      const user = req.get('x-user') || 'a';
      req.context = { tenantId: 't' } as Request['context'];
      req.user = { userId: user } as Request['user'];
      next();
    });
    app.use(aiRateLimiter, (_req, res) => { res.sendStatus(200); });
    const url = await start(app);
    const seen = await statuses(31, () => fetch(url, { method: 'POST' }));
    expect(seen[29]).toBe(200);
    expect(seen[30]).toBe(429);
    expect((await fetch(url, { method: 'POST', headers: { 'x-user': 'b' } })).status).toBe(200);
    expect((await fetch(url)).status).toBe(200);
  });
});

describe('back-pressure', () => {
  it('answers 503 while full, keeps health checks working, and recovers', async () => {
    const waiting: Array<() => void> = [];
    const app = express();
    app.use(loadShed(2));
    app.get('/slow', (_req, res) => { waiting.push(() => res.sendStatus(200)); });
    app.get('/fast', (_req, res) => { res.sendStatus(200); });
    app.get('/health', (_req, res) => { res.sendStatus(200); });
    const url = await start(app);

    const gone = new AbortController();
    const first = fetch(`${url}/slow`);
    const second = fetch(`${url}/slow`, { signal: gone.signal }).catch(() => null);
    while (waiting.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));

    const refused = await fetch(`${url}/fast`);
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('2');
    expect((await fetch(`${url}/health`)).status).toBe(200);

    // A visitor who leaves frees the place as well.
    gone.abort();
    await second;
    let status = 503;
    for (let i = 0; i < 50 && status !== 200; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      status = (await fetch(`${url}/fast`)).status;
    }
    expect(status).toBe(200);
    waiting[0]();
    expect((await first).status).toBe(200);
  });
});
