// The traces and evaluation page and its API: npm run web
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfigOrExit, webSchema } from '../../config.ts';
import { createPool } from '../../db/pool.ts';
import { createLogger } from '../../shared/log.ts';
import { createApiHandler } from './server.ts';

const log = createLogger('web');
const config = loadConfigOrExit(webSchema);
const staticDir = fileURLToPath(new URL('../../../dist/ui', import.meta.url));

if (!existsSync(staticDir))
  log.warn('the page has not been built; only the API is served. Run: npm run build:web');

const db = createPool(config.DATABASE_URL, 5, { readOnly: true });
const handle = createApiHandler({
  db,
  slowMs: config.SLOW_TRACE_MS,
  token: config.WEB_API_TOKEN,
  staticDir,
  evalsDir: fileURLToPath(new URL('../../../evals/results', import.meta.url)),
  log,
});
const server = createServer((req, res) => void handle(req, res));
server.listen(config.WEB_PORT, config.WEB_HOST, () => {
  log.info('traces page ready', { url: `http://${config.WEB_HOST}:${config.WEB_PORT}` });
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => void db.end().then(() => process.exit(0))));
}
