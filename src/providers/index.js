// Chooses mock or real providers. Real ones are used only when keys are present and MOCK_MODE is off.
import { config } from '../config.js';
import { createMockLlm } from './llm/mock.js';
import { createMockHttp } from './http/mock.js';
import { realHttp } from './http/real.js';
import { createMockGmail } from './gmail/mock.js';

let current = null;

async function build() {
  if (config.mockMode) {
    return { mode: 'mock', llm: createMockLlm(), http: createMockHttp(), gmail: createMockGmail({ email: config.fromEmail }) };
  }
  const { createAnthropicLlm } = await import('./llm/anthropic.js');
  const { createGoogleGmail } = await import('./gmail/google.js');
  return { mode: 'live', llm: createAnthropicLlm(), http: realHttp, gmail: createGoogleGmail() };
}

export async function providers() {
  if (!current) current = await build();
  return current;
}

// Tests inject their own fakes.
export function setProviders(p) {
  current = p;
}
