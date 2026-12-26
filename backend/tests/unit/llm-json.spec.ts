// The one place that asks Claude or ChatGPT for JSON. Claude answers from a local stand-in server; nothing leaves this machine.
import http from 'http';
import { AddressInfo } from 'net';

const openaiCreate = jest.fn();
const countTokens = jest.fn();
jest.mock('../../src/config/redis', () => ({ getRedisClient: () => null }));
jest.mock('../../src/modules/ai-agent/agent-llm', () => ({
  openai: () => ({ chat: { completions: { create: (p: unknown) => openaiCreate(p) } } }),
  countTokens: (...a: unknown[]) => countTokens(...a),
}));

import { agentConfig } from '../../src/modules/ai-agent/agent-config';
import { askJson } from '../../src/modules/ai-agent/llm-json';

const question = { name: 'q', schema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false }, system: 'Be brief.', user: 'Hello' };
const saved = { ...process.env };
let server: http.Server;
let requests: Array<{ headers: http.IncomingHttpHeaders; body: any }> = [];
let reply: { status: number; body: unknown };

const message = (over: Record<string, unknown> = {}) => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', stop_sequence: null,
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: '{"a":"b"}' }],
  usage: { input_tokens: 11, output_tokens: 7 }, ...over,
});

beforeAll((done) => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      requests.push({ headers: req.headers, body: JSON.parse(raw) });
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  }).listen(0, '127.0.0.1', done);
});
afterAll((done) => { process.env = saved; server.close(done); });
beforeEach(() => {
  requests = []; openaiCreate.mockReset(); countTokens.mockReset();
  reply = { status: 200, body: message() };
  process.env = { ...saved, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  for (const k of ['ANTHROPIC_API_KEY', 'AI_REP_PROVIDER', 'AI_REP_CLAUDE_MODEL', 'AI_REP_CLAUDE_BULK_MODEL']) delete process.env[k];
});

it('uses OpenAI, with the same request as before, when there is no Claude key', async () => {
  openaiCreate.mockResolvedValueOnce({ choices: [{ message: { content: '{"a":"x"}', refusal: null } }], usage: { prompt_tokens: 1, completion_tokens: 2 } });
  expect(await askJson('t1', question)).toEqual({ content: '{"a":"x"}', refused: false });
  expect(openaiCreate).toHaveBeenCalledWith({
    model: agentConfig.model,
    response_format: { type: 'json_schema', json_schema: { name: 'q', strict: true, schema: question.schema } },
    messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello' }],
  });
  expect(requests).toHaveLength(0);
});

it('uses Claude as soon as its key is there, and counts the tokens', async () => {
  process.env.ANTHROPIC_API_KEY = 'stand-in';
  expect(await askJson('t1', { ...question, temperature: 0.6, maxTokens: 900 })).toEqual({ content: '{"a":"b"}', refused: false });
  const { body, headers } = requests[0];
  expect(headers.authorization).toBe('Bearer stand-in');
  expect(headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
  expect(body).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', system: 'Be brief.', output_config: { effort: 'medium', format: { type: 'json_schema', schema: question.schema } } });
  expect(body).not.toHaveProperty('temperature');
  expect(countTokens).toHaveBeenCalledWith('t1', { prompt_tokens: 11, completion_tokens: 7 });
  expect(openaiCreate).not.toHaveBeenCalled();
});

it('small jobs use the cheaper Claude model, without the fallback it does not have', async () => {
  process.env.ANTHROPIC_API_KEY = 'stand-in';
  await askJson('t1', { ...question, size: 'bulk' });
  expect(requests[0].body).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'low' } });
  expect(requests[0].body).not.toHaveProperty('fallbacks');
});

it.each([['refusal', true], ['max_tokens', false], ['schema_enforcement_failed', false]])('gives no answer when Claude stops with %s', async (stop_reason, refused) => {
  process.env.ANTHROPIC_API_KEY = 'stand-in';
  reply.body = message({ stop_reason });
  expect(await askJson('t1', question)).toEqual({ content: null, refused });
});

it('passes on the status of an error, so callers can tell a bad message from an outage', async () => {
  process.env.ANTHROPIC_API_KEY = 'stand-in';
  reply = { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'no' } } };
  await expect(askJson('t1', question)).rejects.toMatchObject({ status: 400 });
});

it('AI_REP_PROVIDER decides when both keys are there, and a missing key is reported', async () => {
  process.env.ANTHROPIC_API_KEY = 'stand-in';
  process.env.AI_REP_PROVIDER = 'openai';
  expect(agentConfig.writer).toBe('openai');
  process.env.AI_REP_PROVIDER = 'claude';
  delete process.env.ANTHROPIC_API_KEY;
  expect(agentConfig.writer).toBe('claude');
  expect(agentConfig.writerConfigured).toBe(false);
});
