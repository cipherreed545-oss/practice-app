// Starts the API. Settings come from environment variables (see .env.example).
import { buildApp } from './app.ts';
import { cognitoVerifier, createDevAuth } from './auth.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb, createPool } from './db.ts';
import { s3Storage } from './storage.ts';
import { MfaNotRequired, assertMfaRequired, cognitoIdentityProvider, devIdentityProvider } from './idp.ts';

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
  const idp = devIdentityProvider(config.devIdpFile!);
  app = buildApp({ config, db, storage, idp, verifier: dev.verifier, devSign: dev.sign, devAccounts: idp.accounts, devIsDisabled: idp.isDisabled });
  app.log.warn('Development login is on. Dummy data only.');
} else {
  try {
    await assertMfaRequired(config.cognito!);
  } catch (err) {
    console.error(`API not started: ${err instanceof MfaNotRequired ? err.message : 'could not check the Cognito user pool settings.'}`);
    process.exit(1);
  }
  app = buildApp({ config, db, storage, idp: cognitoIdentityProvider(config.cognito!), verifier: cognitoVerifier(config.cognito!) });
}
app.addHook('onClose', () => db.close());
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
await app.listen({ host: config.host, port: config.port });
