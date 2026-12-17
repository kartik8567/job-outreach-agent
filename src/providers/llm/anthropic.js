// Real LLM provider: Anthropic Messages API through the official SDK.
// Used only when ANTHROPIC_API_KEY is set and MOCK_MODE is off.
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config.js';

// Models that accept the server-side refusal fallback ("default" routes by refusal category).
// Haiku 5.5 has no server-side fallback, so it is called on the plain endpoint.
const FALLBACK_MODELS = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1']);

export class LlmRefusalError extends Error {}

export { webSearchTool, webFetchTool } from './tools.js';

// Pulls every URL the server tools actually returned, so facts can be checked against real sources.
function collectSources(content, into) {
  for (const block of content) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const r of block.content) if (r.url) into.set(r.url, { url: r.url, title: r.title || null, kind: 'search', page_age: r.page_age || null });
    }
    if (block.type === 'web_fetch_tool_result' && block.content && !block.content.error_code) {
      const url = block.content.url;
      const src = block.content.content?.source;
      const text = src?.type === 'text' ? src.data : null;
      if (url) into.set(url, { url, title: block.content.content?.title || null, kind: 'fetch', text: text ? String(text).slice(0, 60_000) : null });
    }
  }
}

export function createAnthropicLlm({ apiKey = config.anthropicApiKey } = {}) {
  const client = new Anthropic({ apiKey, maxRetries: 3, timeout: 10 * 60 * 1000 });

  return {
    name: 'anthropic',
    /**
     * run(task, opts) -> { text, json, sources: [{url,title,kind,text?}], usage }
     * opts: { model, system, prompt, schema?, tools?, effort?, maxTokens?, thinking?, allowTruncated? }
     * thinking:false turns thinking off where the model allows it (Haiku 5.5 at effort high or below);
     * used for plain extraction calls so output tokens are not spent on reasoning.
     * allowTruncated: return the text so far when max_tokens is hit (free-text notes), instead of failing.
     * The system prompt is stable per task and marked for prompt caching; volatile data goes in the user turn.
     */
    async run(task, { model, system, prompt, schema, tools, effort, maxTokens = 16000, thinking = true, allowTruncated = false }) {
      const output_config = {};
      if (schema) output_config.format = { type: 'json_schema', schema };
      if (effort) output_config.effort = effort;
      const base = {
        model,
        max_tokens: maxTokens,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        ...(tools?.length ? { tools } : {}),
        // Only Haiku 5.5 accepts disabled thinking (Sonnet/Opus 5.5 return 400 for it), and only without tools here.
        ...(!thinking && /^claude-haiku-5-5/.test(model) && !tools?.length ? { thinking: { type: 'disabled' } } : {}),
        ...(Object.keys(output_config).length ? { output_config } : {}),
      };
      const messages = [{ role: 'user', content: prompt }];
      const sources = new Map();
      const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, web_searches: 0, web_fetches: 0 };
      const useFallback = FALLBACK_MODELS.has(model);
      let response;
      let container;

      for (let i = 0; i < 6; i++) {
        const params = { ...base, messages, ...(container ? { container } : {}) };
        try {
          response = useFallback
            ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
            : await client.messages.create(params);
        } catch (err) {
          if (err instanceof Anthropic.AuthenticationError) throw new Error('Anthropic API key was rejected (401). Check ANTHROPIC_API_KEY.');
          if (err instanceof Anthropic.RateLimitError) throw new Error('Anthropic rate limit hit (429). The job will retry later.');
          if (err instanceof Anthropic.BadRequestError) throw new Error(`Anthropic rejected the request (400): ${err.message}`);
          if (err instanceof Anthropic.APIError) throw new Error(`Anthropic API error ${err.status}: ${err.message}`);
          throw err;
        }
        const u = response.usage || {};
        usage.input_tokens += u.input_tokens || 0;
        usage.output_tokens += u.output_tokens || 0;
        usage.cache_read_input_tokens += u.cache_read_input_tokens || 0;
        usage.cache_creation_input_tokens += u.cache_creation_input_tokens || 0;
        usage.web_searches += u.server_tool_use?.web_search_requests || 0;
        usage.web_fetches += u.server_tool_use?.web_fetch_requests || 0;
        collectSources(response.content, sources);
        if (response.container?.id) container = response.container.id;
        if (response.stop_reason !== 'pause_turn') break;
        // Server-side tool loop paused: send the turn back unchanged and the server resumes.
        messages.push({ role: 'assistant', content: response.content });
      }

      if (response.stop_reason === 'refusal') {
        throw new LlmRefusalError(`Model declined the ${task} request (${response.stop_details?.category ?? 'no category'})`);
      }
      if (response.stop_reason === 'pause_turn') throw new Error(`${task}: turn still paused after 6 resumes`);
      if (response.stop_reason === 'max_tokens' && !allowTruncated) throw new Error(`${task}: output hit max_tokens`);

      const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      let json = null;
      if (schema) {
        try { json = JSON.parse(text); } catch { throw new Error(`${task}: model did not return valid JSON`); }
      }
      return { text, json, sources: [...sources.values()], usage, model: response.model || model };
    },
  };
}
