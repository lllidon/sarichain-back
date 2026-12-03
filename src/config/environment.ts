export function validateEnvironment(env: Record<string, unknown>) {
  const secret = env.JWT_SECRET;
  if (typeof secret !== 'string' || Buffer.byteLength(secret.trim()) < 32) throw new Error('JWT_SECRET must contain at least 32 bytes.');

  const adminPassword = env.BOOTSTRAP_ADMIN_PASSWORD;
  if (adminPassword !== undefined && adminPassword !== '' &&
      (typeof adminPassword !== 'string' || adminPassword.length < 8 || adminPassword.length > 128)) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must contain 8 to 128 characters.');
  }

  const demoPassword = env.SEED_ACCESS_DEMO_PASSWORD;
  if (env.SEED_ACCESS_DEMO === 'true' &&
      (typeof demoPassword !== 'string' || demoPassword.length < 12 || demoPassword.length > 128)) {
    throw new Error('Set SEED_ACCESS_DEMO_PASSWORD to a password of 12 to 128 characters.');
  }

  const uri = env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017';
  if (typeof uri !== 'string' || !/^mongodb(?:\+srv)?:\/\//.test(uri)) {
    throw new Error('MONGODB_URI must use the mongodb:// or mongodb+srv:// scheme.');
  }

  const mongoMode = env.MONGODB_MODE === undefined ? 'auto'
    : typeof env.MONGODB_MODE === 'string' ? env.MONGODB_MODE.trim().toLowerCase() : '';
  if (!['auto', 'standalone', 'replica'].includes(mongoMode)) throw new Error('MONGODB_MODE must be auto, standalone, or replica.');

  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');

  const businessBackendUrl = env.BUSINESS_BACKEND_URL;
  const businessProvisioningToken = env.BUSINESS_PROVISIONING_TOKEN;
  if (businessBackendUrl !== undefined && businessBackendUrl !== '') {
    try { new URL(String(businessBackendUrl)); }
    catch { throw new Error('BUSINESS_BACKEND_URL must be a valid absolute URL.'); }
  }
  if (businessProvisioningToken !== undefined && businessProvisioningToken !== '' &&
      (typeof businessProvisioningToken !== 'string' || Buffer.byteLength(businessProvisioningToken) < 32)) {
    throw new Error('BUSINESS_PROVISIONING_TOKEN must contain at least 32 bytes.');
  }
  if (Boolean(businessBackendUrl) !== Boolean(businessProvisioningToken)) {
    throw new Error('BUSINESS_BACKEND_URL and BUSINESS_PROVISIONING_TOKEN must be configured together.');
  }

  const businessDocumentKey = env.BUSINESS_APPLICATION_DOCUMENT_ENCRYPTION_KEY;
  if (businessDocumentKey !== undefined && businessDocumentKey !== '' &&
    (typeof businessDocumentKey !== 'string' || !/^[a-f0-9]{64}$/i.test(businessDocumentKey))) {
    throw new Error('BUSINESS_APPLICATION_DOCUMENT_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  }
  return { ...env, JWT_SECRET: secret, MONGODB_URI: uri, MONGODB_MODE: mongoMode, PORT: port };
}
