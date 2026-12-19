import { config, assertServerSecrets } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { createApp } from './server/app.js';
import { log } from './lib/log.js';
import { providers } from './providers/index.js';

process.env.SERVICE_NAME ||= 'app';

async function main() {
  assertServerSecrets();
  await migrate();
  const app = createApp();
  const server = app.listen(config.port, () => log.info('dashboard listening', { url: config.publicBaseUrl, mock: config.mockMode }));
  // Build the providers now, so the first page after a restart does not wait for them (about a second).
  providers().catch((err) => log.warn('providers warm-up failed', { error: err.message }));
  const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => { log.error('startup failed', { error: e.message }); process.exit(1); });
