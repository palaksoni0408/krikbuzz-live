import { loadConfig } from './config.js';
import { log } from './log.js';
import { createApp } from './server.js';

const config = loadConfig();
const app = await createApp(config);
app.http.listen(config.PORT, () => log.info('Krikbuzz Live API is up', { port: config.PORT }));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    // Don't let a stuck connection hold up a deploy.
    setTimeout(() => process.exit(1), 10_000).unref();
    await app.close();
    process.exit(0);
  });
}
