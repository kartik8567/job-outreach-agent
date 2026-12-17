// USD prices per million tokens (Anthropic first-party API, as published 2026-11-03),
// plus web search at $10 per 1,000 searches. Web fetch has no per-call fee, only the tokens it adds.
export const PRICES = {
  // Haiku 5.5: prompts above 100k tokens are billed at the long-context rate; we keep requests well below.
  'claude-haiku-5-5': { input: 0.10, output: 0.50, cacheRead: 0.01, longInput: 0.50, longOutput: 2.50, longThreshold: 100_000 },
  'claude-sonnet-5-5': { input: 2.00, output: 10.00, cacheRead: 0.10 },
  'claude-opus-5-5': { input: 4.00, output: 20.00, cacheRead: 0.20 },
};
export const WEB_SEARCH_USD = 10 / 1000;
export const USD_TO_INR = Number(process.env.USD_TO_INR || 88);

// Cost of recorded usage. Each api_usage row is one API call.
export function costUsd({ model, input_tokens = 0, output_tokens = 0, cache_read_tokens = 0, cache_write_tokens = 0, web_searches = 0 }) {
  const p = PRICES[model] || PRICES['claude-sonnet-5-5'];
  const long = p.longThreshold && input_tokens + cache_read_tokens + cache_write_tokens > p.longThreshold;
  const inRate = long ? p.longInput : p.input;
  const outRate = long ? p.longOutput : p.output;
  return (input_tokens * inRate + cache_write_tokens * inRate * 1.25 + cache_read_tokens * (p.cacheRead ?? inRate * 0.1) + output_tokens * outRate) / 1e6
    + web_searches * WEB_SEARCH_USD;
}

export const fmtUsd = (x) => `$${x.toFixed(x < 0.1 ? 4 : 2)}`;
export const fmtInr = (x) => `₹${(x * USD_TO_INR).toFixed(2)}`;
