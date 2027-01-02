import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.string().default(''),
  RENDER_EXTERNAL_URL: z.string().default(''),
  ALLOWED_ORIGINS: z.string().default(''),
  ADMIN_API_KEY: z.string().default(''),
  PARTNER_TOKEN: z.string().default(''),
  ENCRYPTION_KEY: z.string().default(''),
  STORAGE_MODE: z.enum(['auto', 'postgres', 'supabase', 'local']).default('auto'),
  DATABASE_URL: z.string().default(''),
  SUPABASE_URL: z.string().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  SUPABASE_MEDIA_BUCKET: z.string().default('pingbox-media'),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash-lite'),
  RATE_LIMIT_RPS: z.coerce.number().int().positive().default(50),
  ADMIN_RATE_LIMIT_RPS: z.coerce.number().int().positive().default(20),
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
const isProd = raw.NODE_ENV === 'production';

// Fail fast in production if critical secrets are missing or weak.
if (isProd) {
  const missing: string[] = [];
  if (raw.ADMIN_API_KEY.trim().length < 16) {
    missing.push('ADMIN_API_KEY (min 16 chars)');
  }
  if (raw.ENCRYPTION_KEY.trim().length < 32) {
    missing.push('ENCRYPTION_KEY (min 32 chars, recommended 64-char hex)');
  }
  if (missing.length > 0) {
    throw new Error(`Refusing to start in production without secure secrets: ${missing.join(', ')}`);
  }
}

const hasPostgres = Boolean(raw.DATABASE_URL.trim());
const hasSupabase = Boolean(raw.SUPABASE_URL.trim() && raw.SUPABASE_SERVICE_ROLE_KEY.trim());
const resolvedStorageMode: 'postgres' | 'supabase' | 'local' =
  raw.STORAGE_MODE === 'postgres'
    ? 'postgres'
    : raw.STORAGE_MODE === 'supabase'
      ? 'supabase'
      : raw.STORAGE_MODE === 'local'
        ? 'local'
        : hasPostgres
          ? 'postgres'
          : hasSupabase
            ? 'supabase'
            : 'local';

if (resolvedStorageMode === 'postgres' && !hasPostgres) {
  throw new Error('STORAGE_MODE=postgres requires DATABASE_URL');
}
if (resolvedStorageMode === 'supabase' && !hasSupabase) {
  throw new Error('STORAGE_MODE=supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
}

const publicBaseUrl =
  raw.PUBLIC_BASE_URL.replace(/\/+$/, '') ||
  raw.RENDER_EXTERNAL_URL.replace(/\/+$/, '') ||
  `http://localhost:${raw.PORT}`;

const allowedOrigins = raw.ALLOWED_ORIGINS
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

export const config = {
  nodeEnv: raw.NODE_ENV,
  isProd,
  isTest: raw.NODE_ENV === 'test',
  port: raw.PORT,
  publicBaseUrl,
  allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : [publicBaseUrl],
  adminApiKey: raw.ADMIN_API_KEY.trim(),
  partnerToken: raw.PARTNER_TOKEN.trim(),
  encryptionKeyHex: raw.ENCRYPTION_KEY.trim(),
  storageMode: resolvedStorageMode,
  databaseUrl: raw.DATABASE_URL.trim(),
  supabaseUrl: raw.SUPABASE_URL.trim(),
  supabaseServiceRoleKey: raw.SUPABASE_SERVICE_ROLE_KEY.trim(),
  supabaseMediaBucket: raw.SUPABASE_MEDIA_BUCKET.trim() || 'pingbox-media',
  geminiApiKey: raw.GEMINI_API_KEY.trim(),
  geminiModel: raw.GEMINI_MODEL.trim() || 'gemini-2.5-flash-lite',
  rateLimitRps: raw.RATE_LIMIT_RPS,
  adminRateLimitRps: raw.ADMIN_RATE_LIMIT_RPS,
  webhookTimeoutMs: raw.WEBHOOK_TIMEOUT_MS,
  webhookRetryIntervalMs: raw.WEBHOOK_RETRY_INTERVAL_MS,
  logLevel: raw.LOG_LEVEL,
  localDataDir: process.env.LOCAL_DATA_DIR?.trim() || '.data',
} as const;
