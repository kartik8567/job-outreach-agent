// Server-side tool definitions (Anthropic-hosted). Version strings from Anthropic's API docs:
// web_search_20260318 / web_fetch_20260318 (dynamic filtering; Claude 4.6+ models incl. Haiku 5.5).
// Web search costs $10 per 1,000 searches; web fetch has no per-call fee, only the tokens it adds.
export function webSearchTool(maxUses) {
  return { type: 'web_search_20260318', name: 'web_search', max_uses: maxUses, user_location: { type: 'approximate', country: 'IN', timezone: 'Asia/Kolkata' } };
}

// allowedDomains restricts fetches to those hosts (subdomains included); otherwise blockedDomains applies.
// The API takes one list or the other, never both. LinkedIn is never fetched.
export function webFetchTool(maxUses, maxContentTokens, { allowedDomains = null, blockedDomains = ['linkedin.com'] } = {}) {
  const tool = { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: maxUses, max_content_tokens: maxContentTokens };
  if (allowedDomains?.length) tool.allowed_domains = [...new Set(allowedDomains)].filter((d) => !/linkedin\.com$/i.test(d));
  else if (blockedDomains?.length) tool.blocked_domains = blockedDomains;
  return tool;
}
