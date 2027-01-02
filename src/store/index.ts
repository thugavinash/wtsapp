import { config } from '../config.js';
import type { StorageMode } from '../types.js';
import { LocalStore } from './localStore.js';
import { PostgresStore } from './postgresStore.js';
import { SupabaseStore } from './supabaseStore.js';
import type { DataStore } from './types.js';

export function createStore(overrideMode?: StorageMode): DataStore {
  const mode = overrideMode || config.storageMode;
  if (mode === 'postgres') return new PostgresStore();
  if (mode === 'supabase') return new SupabaseStore();
  return new LocalStore();
}
