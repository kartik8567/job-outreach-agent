// Server-side tool definitions (Anthropic-hosted). Version strings from Anthropic's API docs:
// web_search_20260318 / web_fetch_20260318 (dynamic filtering; Claude 4.6+ models incl. Haiku 5.5).
export function webSearchTool(maxUses) {
  return { type: 'web_search_20260318', name: 'web_search', max_uses: maxUses, user_location: { type: 'approximate', country: 'IN', timezone: 'Asia/Kolkata' } };
}

export function webFetchTool(maxUses, maxContentTokens) {
  return { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: maxUses, max_content_tokens: maxContentTokens };
}
