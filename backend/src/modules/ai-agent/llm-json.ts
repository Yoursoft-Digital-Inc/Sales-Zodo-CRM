// src/modules/ai-agent/llm-json.ts
// One question to the AI, one JSON answer that follows a schema. The AI Sales Rep and "Help me write" ask through here,
// so either Claude (ANTHROPIC_API_KEY) or ChatGPT (OPENAI_API_KEY) can do the thinking. With only the OpenAI key set,
// the request is exactly what it was before Claude was added.
import Anthropic from '@anthropic-ai/sdk';
import { agentConfig } from './agent-config';
import { countTokens, openai } from './agent-llm';

export interface JsonQuestion {
    /** A short name for the schema. */
    name: string;
    schema: Record<string, unknown>;
    system: string;
    user: string;
    /** "bulk" is the cheaper model, for small sorting and summary jobs. */
    size?: 'main' | 'bulk';
    /** ChatGPT only; Claude takes no temperature. */
    temperature?: number;
    maxTokens?: number;
}

export interface JsonAnswer {
    /** The JSON text, or null when there is no usable answer. */
    content: string | null;
    /** The AI declined to answer. */
    refused: boolean;
}

/** Room for Claude to think as well as answer; the answers themselves are short. */
const CLAUDE_MAX_TOKENS = 16_000;

let client: Anthropic | null = null;
let clientKey = '';

function claude(): Anthropic {
    const key = agentConfig.claudeKey;
    if (!key) throw new Error('Claude needs ANTHROPIC_API_KEY on the server.');
    if (!client || clientKey !== key) {
        client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 120_000 });
        clientKey = key;
    }
    return client;
}

async function askClaude(tenantId: string, q: JsonQuestion): Promise<JsonAnswer> {
    const bulk = q.size === 'bulk';
    const model = bulk ? agentConfig.claudeBulkModel : agentConfig.claudeModel;
    const response = await claude().beta.messages.create({
        model,
        max_tokens: CLAUDE_MAX_TOKENS,
        system: q.system,
        messages: [{ role: 'user', content: q.user }],
        output_config: { effort: bulk ? 'low' : 'medium', format: { type: 'json_schema', schema: q.schema } },
        // A safety refusal is tried once on the model Anthropic recommends for it. Haiku has no such fallback.
        ...(model.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const }),
    });
    await countTokens(tenantId, { prompt_tokens: response.usage.input_tokens, completion_tokens: response.usage.output_tokens });
    if (response.stop_reason === 'refusal') return { content: null, refused: true };
    // Any other stop (cut off, or the schema was not followed) leaves JSON that cannot be trusted.
    if (response.stop_reason !== 'end_turn') return { content: null, refused: false };
    // After a fallback, the last text block is the finished answer.
    let content: string | null = null;
    for (const block of response.content) if (block.type === 'text') content = block.text;
    return { content, refused: false };
}

async function askOpenAi(tenantId: string, q: JsonQuestion): Promise<JsonAnswer> {
    const model = q.size === 'bulk' ? agentConfig.bulkModel : agentConfig.model;
    // The models that think first refuse a temperature and max_tokens, and their thinking counts in the limit.
    const thinks = /^(gpt-5|o\d)/.test(model);
    const response = await openai().chat.completions.create({
        model,
        ...(q.temperature === undefined || thinks ? {} : { temperature: q.temperature }),
        ...(q.maxTokens === undefined || thinks ? {} : { max_tokens: q.maxTokens }),
        response_format: { type: 'json_schema', json_schema: { name: q.name, strict: true, schema: q.schema } },
        messages: [
            { role: 'system', content: q.system },
            { role: 'user', content: q.user },
        ],
    });
    await countTokens(tenantId, response.usage);
    const message = response.choices[0]?.message;
    return { content: message?.refusal ? null : message?.content || null, refused: Boolean(message?.refusal) };
}

/** Throws when the service cannot be reached or rejects the request; the caller decides what that means. */
export async function askJson(tenantId: string, question: JsonQuestion): Promise<JsonAnswer> {
    return agentConfig.writer === 'claude' ? askClaude(tenantId, question) : askOpenAi(tenantId, question);
}
