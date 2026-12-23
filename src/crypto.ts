import crypto from 'node:crypto';
import { config } from './config.js';
import { logger } from './logger.js';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;

let cachedKey: Buffer | null = null;
let warnedEphemeral = false;

function getKey(): Buffer {
  if (cachedKey) return cachedKey;
  if (config.encryptionKeyHex) {
    if (/^[0-9a-fA-F]{64}$/.test(config.encryptionKeyHex)) {
      cachedKey = Buffer.from(config.encryptionKeyHex, 'hex');
      return cachedKey;
    }
    // Derive deterministic 32-byte key if user supplied a passphrase
    cachedKey = crypto.createHash('sha256').update(config.encryptionKeyHex).digest();
    return cachedKey;
  }

  if (!warnedEphemeral && !config.isTest) {
    warnedEphemeral = true;
    logger.warn(
      'ENCRYPTION_KEY is not set — deriving a local dev key. Set a 64-char hex ENCRYPTION_KEY in production so sessions survive restarts.'
    );
  }
  // Stable dev-only fallback derived from SUPABASE_SERVICE_ROLE_KEY or static dev label
  const seed = config.supabaseServiceRoleKey || config.adminApiKey || 'pingbox-dev-insecure-key';
  cachedKey = crypto.createHash('sha256').update(seed).digest();
  return cachedKey;
}

export function encryptString(plaintext: string): string {
  const key = getKey();
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptString(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv(ALGO, getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function generateToken(prefix = 'pb_live_'): string {
  return `${prefix}${crypto.randomBytes(18).toString('hex')}`;
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}
