// Copied from backend/src/anthropic-model.ts (pre-hackathon NEAR code).
// The model behind AI drafting and review: Claude through the official SDK, with the owner's key (MARKET_AI_API_KEY,
// always passed in, never read from the environment here) and model (MARKET_AI_MODEL, claude-sonnet-5-5 by default:
// Claude Sonnet 5.5 since 4 Dec 2026, Claude Opus 5.5 before).
// The base URL is configurable (MARKET_AI_BASE_URL, the SDK's default otherwise): the operator may point it at an
// Anthropic-compatible endpoint (e.g. https://api.meta.ai with a muse-* model). The request options only Anthropic's
// own API accepts — the server-side-fallback beta plus `fallbacks`, and the `effort` in `output_config` — are sent
// only when the base URL is Anthropic's; other hosts get a plain structured-outputs request (see isAnthropicBaseUrl).
// Each call asks for JSON in the caller's schema (structured outputs) at medium effort, set explicitly (Sonnet 5.5's own
// default is high); the request sends no `thinking`, so the model thinks adaptively, and effort is how much. A request
// with attachments (the AI judge's PDFs and images of an evidence item) sends them as document and image blocks before
// the text; every other request's user message is the plain text, as before. A refusal that remains is ModelRefusal;
// an API error, an answer cut off at the token limit, or one that is not JSON is ModelFailure.
import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { ModelFailure, ModelRefusal, type ModelCall, type ModelRequest } from './market-ai.js';
import { wellFormed } from './source-reader.js';

export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** The Anthropic API base URL the official SDK uses when no other base URL is given. */
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const MAX_TOKENS = 16_000;
const TIMEOUT_MS = 120_000;

type MessagesClient = Pick<Anthropic['beta']['messages'], 'create'>;
/** Non-streaming beta.messages.create params: this service never streams. */
type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming;

/** Whether `baseURL` is Anthropic's own API (undefined means the SDK default, which is Anthropic's). */
export function isAnthropicBaseUrl(baseURL: string | undefined): boolean {
  if (baseURL === undefined) return true;
  return baseURL.replace(/\/+$/, '').toLowerCase() === ANTHROPIC_BASE_URL;
}

/**
 * The user message's content: the plain text, exactly as before, unless the request attaches files (the AI judge's
 * PDFs and images); then those content blocks, in order, followed by the text block.
 */
function userContent(req: Pick<ModelRequest, 'user' | 'attachments'>): string | Anthropic.Beta.BetaContentBlockParam[] {
  // A surrogate half without its partner (in a note, a page, a file, a market's text) is sent as U+FFFD: the API
  // refuses a request that carries one, which would fail the same call every time it is tried.
  const user = wellFormed(req.user);
  if (!req.attachments?.length) return user;
  return [...req.attachments, { type: 'text', text: user }];
}

/** The beta.messages.create params for `req`, without the Anthropic-only options when the host is not Anthropic's. */
export function buildMessageParams(
  req: Pick<ModelRequest, 'system' | 'user' | 'schema' | 'attachments'>,
  model: string,
  baseURL: string | undefined,
): CreateParams {
  const format = { type: 'json_schema' as const, schema: req.schema };
  if (isAnthropicBaseUrl(baseURL)) {
    return {
      model,
      max_tokens: MAX_TOKENS,
      betas: [FALLBACK_BETA as Anthropic.Beta.AnthropicBeta],
      fallbacks: 'default',
      system: wellFormed(req.system),
      messages: [{ role: 'user', content: userContent(req) }],
      output_config: { effort: 'medium', format },
    };
  }
  // An Anthropic-compatible endpoint: no server-side-fallback beta, no `fallbacks`, no `effort`. The json_schema
  // format stays, because the callers parse the answer against it and compatible muse-* endpoints serve it. Attached
  // files go as the same document and image blocks: the Messages API's own shapes, which a compatible host takes; one
  // that cannot read them answers an error, a ModelFailure (the keeper's judge retries the item later).
  return {
    model,
    max_tokens: MAX_TOKENS,
    system: wellFormed(req.system),
    messages: [{ role: 'user', content: userContent(req) }],
    output_config: { format },
  };
}

export function anthropicModel(
  cfg: { apiKey: string; model: string; baseURL?: string; log?(line: string): void },
  client?: MessagesClient,
): ModelCall {
  const messages = client ?? new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.baseURL, maxRetries: 1, timeout: TIMEOUT_MS }).beta.messages;
  return async (req) => {
    const started = Date.now();
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await messages.create(buildMessageParams(req, cfg.model, cfg.baseURL));
    } catch (e) {
      // The status goes along (undefined for a connection error or a timeout): the judge tells a request the API refused
      // (4xx) from one that may pass later.
      if (e instanceof APIError) throw new ModelFailure(`Anthropic API: ${e.status ?? 'no response'} ${e.message}`, e.status);
      throw e;
    }
    const usage = message.usage;
    // `stop_reason` is read as a string: the SDK's union can lag stop reasons the API already sends.
    const stopReason = message.stop_reason as string;
    cfg.log?.(
      `[market-ai] ${message.model}: ${usage?.input_tokens ?? '?'} in, ${usage?.output_tokens ?? '?'} out, ` +
        `${((Date.now() - started) / 1000).toFixed(1)} s, ${stopReason}`,
    );
    // A refusal's content need not match the schema, so it is never read.
    if (stopReason === 'refusal') throw new ModelRefusal();
    if (stopReason === 'max_tokens') throw new ModelFailure('The answer was cut off at the token limit.');
    // Content before a fallback block is the output of a model that declined; the model that answered starts after the
    // last one. Its thinking can come first: take its first text block. Third-party hosts never send fallback blocks,
    // so the same scan works for them. Block types are read as strings for the same forward-compatibility reason.
    let answerStart = 0;
    message.content.forEach((block, i) => {
      if ((block as { type: string }).type === 'fallback') answerStart = i + 1;
    });
    const textBlock = message.content.slice(answerStart).find((block) => (block as { type: string }).type === 'text');
    const text = textBlock !== undefined && 'text' in textBlock && typeof textBlock.text === 'string' ? textBlock.text : undefined;
    if (text === undefined) throw new ModelFailure('The answer held no text.');
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ModelFailure('The answer was not JSON.');
    }
  };
}
