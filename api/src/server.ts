// Starts the API. Settings come from environment variables (see .env.example).
import { buildApp } from './app.ts';
import { cognitoVerifier, createDevAuth } from './auth.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb, createPool } from './db.ts';
import { s3Storage } from './storage.ts';

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`API not started: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const db = createDb(createPool(config.db));
const storage = s3Storage(config.storage);
let app;
if (config.authMode === 'dev') {
  const dev = await createDevAuth();
  app = buildApp({ config, db, storage, verifier: dev.verifier, devSign: dev.sign });
  app.log.warn('Development login is on. Dummy data only.');
} else {
  app = buildApp({ config, db, storage, verifier: cognitoVerifier(config.cognito!) });
}
app.addHook('onClose', () => db.close());
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({ host: config.host, port: config.port });
