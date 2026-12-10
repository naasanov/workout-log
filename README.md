# workout-log

The server (repo root) and the React client (`client/`) are separate pnpm projects. Every fresh
clone or worktree installs both first:

```
pnpm install --frozen-lockfile
(cd client && pnpm install --frozen-lockfile)
```
