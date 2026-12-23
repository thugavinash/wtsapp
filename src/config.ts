import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.string().default(''),
  RENDER_EXTERNAL_URL: z.string().default(''),
  ADMIN_API_KEY: z.string().default(''),
  PARTNER_TOKEN: z.string().default(''),
  ENCRYPTION_KEY: z.string().default(''),
  STORAGE_MODE: z.enum(['auto', 'supabase', 'local']).default('auto'),
  SUPABASE_URL: z.string().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  SUPABASE_MEDIA_BUCKET: z.string().default('pingbox-media'),
  RATE_LIMIT_RPS: z.coerce.number().int().positive().default(50),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  WEBHOOK_RETRY_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const raw = parsed.data;

const hasSupabase = Boolean(raw.SUPABASE_URL.trim() && raw.SUPABASE_SERVICE_ROLE_KEY.trim());
const resolvedStorageMode: 'supabase' | 'local' =
  raw.STORAGE_MODE === 'supabase'
    ? 'supabase'
    : raw.STORAGE_MODE === 'local'
      ? 'local'
      : hasSupabase
        ? 'supabase'
        : 'local';

if (resolvedStorageMode === 'supabase' && !hasSupabase) {
  throw new Error('STORAGE_MODE=supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
}

export const config = {
  nodeEnv: raw.NODE_ENV,
  isProd: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
  port: raw.PORT,
  publicBaseUrl:
    raw.PUBLIC_BASE_URL.replace(/\/+$/, '') ||
    raw.RENDER_EXTERNAL_URL.replace(/\/+$/, '') ||
    `http://localhost:${raw.PORT}`,
  adminApiKey: raw.ADMIN_API_KEY.trim(),
  partnerToken: raw.PARTNER_TOKEN.trim(),
  encryptionKeyHex: raw.ENCRYPTION_KEY.trim(),
  storageMode: resolvedStorageMode,
  supabaseUrl: raw.SUPABASE_URL.trim(),
  supabaseServiceRoleKey: raw.SUPABASE_SERVICE_ROLE_KEY.trim(),
  supabaseMediaBucket: raw.SUPABASE_MEDIA_BUCKET.trim() || 'pingbox-media',
  rateLimitRps: raw.RATE_LIMIT_RPS,
  webhookTimeoutMs: raw.WEBHOOK_TIMEOUT_MS,
  webhookRetryIntervalMs: raw.WEBHOOK_RETRY_INTERVAL_MS,
  logLevel: raw.LOG_LEVEL,
  localDataDir: process.env.LOCAL_DATA_DIR?.trim() || '.data',
} as const;
