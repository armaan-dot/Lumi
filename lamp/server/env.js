// Load lamp/.env (if present) before any other module reads process.env.
// Imported first by index.js. Existing environment variables win over the file.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
try { process.loadEnvFile(file); } catch { /* no .env: fine, MOCK mode or env set elsewhere */ }
