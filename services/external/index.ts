// Registry for every third-party service the server calls. `external()` returns the real
// clients, or the deterministic fakes when PEAK_FAKE_EXTERNALS=1 (read on each call, so a
// process or test can flip it). See README.md for how to add a service.
import type { Externals } from './types';

export type * from './types';

// Fakes refuse to run against a hosted database (JAWSDB_URL), so a stray flag
// on Heroku can never silently replace real services.
export function useFakeExternals(): boolean {
  if (process.env.PEAK_FAKE_EXTERNALS !== '1') return false;
  if (process.env.JAWSDB_URL) throw new Error('PEAK_FAKE_EXTERNALS=1 is not allowed with JAWSDB_URL set');
  return true;
}

// Loaded lazily: real.ts imports the modules that call back into this registry, and
// fakes pull in ai/test, which production never needs.
export function external(): Externals {
  if (useFakeExternals()) return (require('./fakes') as typeof import('./fakes')).fakeExternals;
  return (require('./real') as typeof import('./real')).realExternals;
}
