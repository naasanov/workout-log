# External services

Every third-party call the server makes goes through `external()` (index.ts). It returns the real
clients, or the deterministic fakes when `PEAK_FAKE_EXTERNALS=1`. Tests and the Playwright e2e
suite use the fakes so nothing touches the network.

## Adding a service (Google sign-in, email, Heroku API, ...)

1. Add an interface to `types.ts` and a field on `Externals`. Keep it at the network boundary:
   caching, mapping and fallbacks stay in the calling module.
2. Add the real implementation to `real.ts` by exporting the existing client function; export a
   `...Live` function from the calling module if its public name now routes through the registry.
3. Add a deterministic fake to `fakes/index.ts` (data in `fakes/fixtures.ts`). If a test needs to
   steer it, expose a setter and a reset next to the fake, like `setFakeLlmScript`.
4. Call `external().yourService` at call time, never at module load, so the env flag stays lazy.
5. `tests/externalFakes.test.js` fails if a service has a real side without a fake or the reverse.
