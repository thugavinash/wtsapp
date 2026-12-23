import { config } from '../config.js';
import { LocalStore } from './localStore.js';
import { SupabaseStore } from './supabaseStore.js';
import type { DataStore } from './types.js';

export function createStore(overrideMode?: 'local' | 'supabase'): DataStore {
  const mode = overrideMode || config.storageMode;
  return mode === 'supabase' ? new SupabaseStore() : new LocalStore();
}
