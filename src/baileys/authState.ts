import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { decryptString, encryptString } from '../crypto.js';
import { logger } from '../logger.js';
import type { DataStore } from '../store/types.js';

/**
 * Custom AES-256-GCM encrypted Baileys v7 AuthenticationState backed by DataStore
 * (Supabase Postgres in production, ./.data JSON in local dev).
 * Eliminates reliance on Render's ephemeral local filesystem.
 */
export async function useEncryptedDbAuthState(
  store: DataStore,
  instanceId: number
): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  const readJson = async <T>(keyId: string): Promise<T | null> => {
    const cipher = await store.getAuthKey(instanceId, keyId);
    if (!cipher) return null;
    try {
      const raw = decryptString(cipher);
      return JSON.parse(raw, BufferJSON.reviver) as T;
    } catch (err) {
      logger.warn({ instanceId, keyId, err }, 'Failed to decrypt/parse auth key');
      return null;
    }
  };

  const writeBatch = async (entries: Record<string, unknown | null>): Promise<void> => {
    const encrypted: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(entries)) {
      if (v === null || v === undefined) {
        encrypted[k] = null;
      } else {
        encrypted[k] = encryptString(JSON.stringify(v, BufferJSON.replacer));
      }
    }
    await store.setAuthKeys(instanceId, encrypted);
  };

  const creds: AuthenticationCreds = (await readJson<AuthenticationCreds>('creds')) || initAuthCreds();
  // Serialize creds writes so rapid pairing bursts never persist out of order on async stores (Supabase).
  let saveChain: Promise<void> = Promise.resolve();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          if (ids.length === 0) return data;
          // Single batched query instead of N individual SELECTs (slashes Supabase Log Ingestion!)
          const keyIds = ids.map((id) => `${type}-${id}`);
          const rows = await store.getAuthKeys(instanceId, keyIds);
          for (const id of ids) {
            const cipher = rows[`${type}-${id}`];
            if (!cipher) continue;
            try {
              let value = JSON.parse(decryptString(cipher), BufferJSON.reviver) as SignalDataTypeMap[T];
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(
                  value as Record<string, unknown>
                ) as unknown as SignalDataTypeMap[T];
              }
              if (value) data[id] = value;
            } catch (err) {
              logger.warn({ instanceId, keyId: `${type}-${id}`, err }, 'Failed to decrypt/parse auth key');
            }
          }
          return data;
        },
        set: async (data) => {
          const batch: Record<string, unknown | null> = {};
          for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
            const catEntries = data[category];
            if (!catEntries) continue;
            for (const id of Object.keys(catEntries)) {
              const value = catEntries[id];
              batch[`${category}-${id}`] = value ?? null;
            }
          }
          if (Object.keys(batch).length > 0) {
            await writeBatch(batch);
          }
        },
      },
    },
    saveCreds: async () => {
      saveChain = saveChain
        .catch(() => {})
        .then(() => writeBatch({ creds }));
      await saveChain;
    },
  };
}
