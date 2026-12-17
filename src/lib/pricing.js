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

// ---- Estimated cost per company for each research mode (Haiku 5.5 everywhere).
// From the owner's real api_usage before this change (6 companies researched in deep mode):
//   research: 18 searches ($0.18) + $0.02 tokens  -> $0.030 searches + $0.0033 tokens per company
//   discovery: 6 searches ($0.06) + $0.005 tokens over 2 days -> about $0.033 a day
//   writer + checker: $0.01 -> $0.0017 per company
// Free mode drops every search and roughly a third of the research input (no search results; pages capped
// at 2,000 characters, boilerplate stripped, 2 web fetches of at most 3,000 tokens each), so research
// tokens are about $0.0025. Lean adds one search for about half the companies (those whose own pages
// show fewer than 2 dated facts).
export const MODE_COST = {
  free: { searchesPerCompany: 0, researchTokensUsd: 0.0025, writeCheckUsd: 0.0017, discoveryPerDayUsd: 0 },
  lean: { searchesPerCompany: 0.5, researchTokensUsd: 0.0028, writeCheckUsd: 0.0017, discoveryPerDayUsd: 0.005 },
  deep: { searchesPerCompany: 3, researchTokensUsd: 0.0033, writeCheckUsd: 0.0017, discoveryPerDayUsd: 0.033 },
};

export function estimateCost(mode, companiesPerDay = 25) {
  const m = MODE_COST[mode] || MODE_COST.free;
  const perCompany = m.searchesPerCompany * WEB_SEARCH_USD + m.researchTokensUsd + m.writeCheckUsd;
  const perDay = perCompany * companiesPerDay + m.discoveryPerDayUsd;
  const r = (x) => Math.round(x * 10000) / 10000;
  return {
    mode, companiesPerDay,
    perCompanyUsd: r(perCompany), perCompanyInr: Math.round(perCompany * USD_TO_INR * 100) / 100,
    perDayUsd: r(perDay), perMonthUsd: Math.round(perDay * 30 * 100) / 100, perMonthInr: Math.round(perDay * 30 * USD_TO_INR),
    maxSearchesPerCompany: mode === 'deep' ? 3 : mode === 'lean' ? 1 : 0,
  };
}
