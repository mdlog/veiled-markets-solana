// New tests for the Solana port: MARKET_AI_BASE_URL. The Anthropic-only request options (the server-side-fallback
// beta plus `fallbacks`, and the `effort` in `output_config`) are sent only when the base URL is Anthropic's. A fake
// model client stands in for the API: no network in these tests.
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { expect, test } from 'vitest';
import { ANTHROPIC_BASE_URL, anthropicModel, buildMessageParams, isAnthropicBaseUrl } from '../src/anthropic-model.js';

type Messages = Pick<Anthropic['beta']['messages'], 'create'>;
type CreateParams = Parameters<Messages['create']>[0];

const REQ = {
  system: 'You review markets.',
  user: 'Review this market.',
  schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
};

/** A test double for beta.messages.create: records its params and answers canned JSON. */
function fakeClient(text = '{"ok":true}') {
  const seen: CreateParams[] = [];
  const client = {
    create: async (params: CreateParams) => {
      seen.push(params);
      // Only the fields anthropicModel reads are filled in; the cast marks this as a test double.
      return {
        model: 'muse-test',
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      } as unknown as Anthropic.Beta.BetaMessage;
    },
  } as unknown as Messages;
  return { client, seen };
}

test('isAnthropicBaseUrl treats an unset base URL (the SDK default) as Anthropic', () => {
  assert.equal(isAnthropicBaseUrl(undefined), true);
  assert.equal(isAnthropicBaseUrl(ANTHROPIC_BASE_URL), true);
  assert.equal(isAnthropicBaseUrl('https://api.anthropic.com/'), true);
  assert.equal(isAnthropicBaseUrl('https://API.ANTHROPIC.COM'), true);
  assert.equal(isAnthropicBaseUrl('https://api.meta.ai'), false);
  assert.equal(isAnthropicBaseUrl('http://api.anthropic.com'), false);
  assert.equal(isAnthropicBaseUrl('https://api.anthropic.com.evil.example'), false);
});

test("Anthropic's own API gets the fallback beta, fallbacks and effort", () => {
  for (const baseURL of [undefined, ANTHROPIC_BASE_URL]) {
    const params = buildMessageParams(REQ, 'claude-sonnet-5-5', baseURL) as unknown as Record<string, unknown>;
    assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(params.fallbacks, 'default');
    const output = params.output_config as Record<string, unknown>;
    assert.equal(output.effort, 'medium');
    assert.deepEqual(output.format, { type: 'json_schema', schema: REQ.schema });
  }
});

test('other hosts lose the Anthropic-only options but keep the JSON schema contract', () => {
  const params = buildMessageParams(REQ, 'muse-test', 'https://api.meta.ai') as unknown as Record<string, unknown>;
  assert.ok(!('betas' in params), 'no server-side-fallback beta');
  assert.ok(!('fallbacks' in params), 'no fallbacks');
  const output = params.output_config as Record<string, unknown>;
  assert.ok(!('effort' in output), 'no effort');
  assert.deepEqual(output.format, { type: 'json_schema', schema: REQ.schema });
  assert.equal(params.model, 'muse-test');
  assert.equal(params.system, REQ.system);
});

test('anthropicModel sends the same split over the wire and parses the answer on both hosts', async () => {
  const plain = fakeClient();
  await anthropicModel({ apiKey: 'k', model: 'claude-sonnet-5-5' }, plain.client)(REQ);
  assert.deepEqual((plain.seen[0] as unknown as Record<string, unknown>).betas, ['server-side-fallback-2026-07-01']);

  const other = fakeClient();
  const answer = await anthropicModel({ apiKey: 'k', model: 'muse-test', baseURL: 'https://api.meta.ai' }, other.client)(REQ);
  assert.deepEqual(answer, { ok: true });
  const sent = other.seen[0] as unknown as Record<string, unknown>;  assert.ok(!('betas' in sent) && !('fallbacks' in sent));
  assert.ok(!('effort' in (sent.output_config as Record<string, unknown>)));
  expect(sent.model).toBe('muse-test');
});
