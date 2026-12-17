import { pool, query } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { setProviders } from '../src/providers/index.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { createMockGmail } from '../src/providers/gmail/mock.js';

let migrated = false;

export async function resetDb() {
  if (!migrated) { await migrate(); migrated = true; }
  const { rows } = await query(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations'`);
  await query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

// Fresh mock providers; pass overrides to replace one (e.g. a lying LLM).
export function useMocks(overrides = {}) {
  const p = { mode: 'mock', llm: createMockLlm(), http: createMockHttp(), gmail: createMockGmail(), ...overrides };
  setProviders(p);
  return p;
}

export async function companyId(domain) {
  return (await query('SELECT id FROM companies WHERE domain=$1', [domain])).rows[0]?.id;
}

export async function stageOf(id) {
  return (await query('SELECT stage FROM companies WHERE id=$1', [id])).rows[0]?.stage;
}

export const closeDb = () => pool.end();
export { query };
