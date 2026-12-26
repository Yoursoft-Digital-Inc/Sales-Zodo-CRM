// The limits on the AI Sales Rep's buttons, with real requests to the real routes. Nothing behind them runs.
import express, { Request, Response } from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

const mockHandlers = new Proxy({}, { get: () => (_req: Request, res: Response) => res.json({ ok: true }) });
jest.mock('../../src/common/middleware/auth.middleware', () => ({ loadEmployee: (_q: unknown, _s: unknown, n: () => void) => n() }));
jest.mock('../../src/common/middleware/data-access.middleware', () => ({ loadDataAccess: (_q: unknown, _s: unknown, n: () => void) => n() }));
jest.mock('../../src/common/middleware/permission.middleware', () => ({ requirePermission: () => (_q: unknown, _s: unknown, n: () => void) => n() }));
jest.mock('../../src/modules/ai-rep/ai-rep.controller', () => ({ aiRepController: mockHandlers }));
jest.mock('../../src/modules/ai-rep/ai-rep.gaps.controller', () => ({ gapsController: mockHandlers }));
jest.mock('../../src/modules/ai-rep/booking/booking.controller', () => ({ bookingController: mockHandlers }));
jest.mock('../../src/modules/ai-rep/reports/reports.controller', () => ({ reportsController: mockHandlers }));
import routes from '../../src/modules/ai-rep/ai-rep.routes';

describe('limits on the AI Sales Rep buttons', () => {
  let server: Server;
  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => { (req as unknown as { context: unknown }).context = { tenantId: req.get('x-tenant') }; next(); });
    app.use(routes);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  const post = async (path: string, tenant: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST', headers: { 'x-tenant': tenant } })).status;

  it('test calls: five an hour for one business, and another business is not held back', async () => {
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) seen.push(await post('/calls/provisioning/test-call', 'a'));
    expect(seen).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await post('/calls/provisioning/test-call', 'b')).toBe(200);
  });

  it('the connection buttons share sixty in fifteen minutes; ordinary pages are not touched', async () => {
    for (let i = 0; i < 60; i++) expect(await post(i % 2 ? '/calls/connection/test' : '/messaging/meta/test', 'c')).toBe(200);
    expect(await post('/messaging/connection/test', 'c')).toBe(429);
    expect(await post('/pause-all', 'c')).toBe(200);
  });
});
