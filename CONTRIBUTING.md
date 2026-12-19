# Contributing to OneHook Client

## Development Workflow

1. Work on a branch (or a git worktree) from `origin/main`; `npm install` also turns on the
   telemetry pre-push hook (`.githooks/pre-push`).
2. Run `npm run dev` to start the dev server (hot reload is on).
3. Before pushing, run `npm run lint`, `npm test` and `npm run build`.
4. Push to `main` as a fast-forward: `git fetch && git rebase origin/main`, then
   `git push origin HEAD:main`. Never force-push and never skip the pre-push hook; it runs the
   telemetry contract check, so fix what it reports.
5. A push to `main` starts the AWS pipeline (README "Deployments are gated on tests").

To bump `onehook-api-client` and re-sync the files OneHookBackend generates, follow the README
sections [Updating `onehook-api-client`](README.md#updating-onehook-api-client) and
[Synced generated files](README.md#synced-generated-files).

Web sign-up is off (`WEB_SIGNUP_ENABLED` is `false`): new members sign up in the iOS or Android app.
See README [Authentication and Sessions](README.md#authentication-and-sessions).

## Project Structure

```
src/
├── api/          # API client and endpoints
├── components/   # React components
├── hooks/        # Custom React hooks
├── lib/          # Utilities (auth, etc.)
├── store/        # Zustand stores
├── tests/        # Test files
├── utils/        # Helper utilities
├── App.tsx       # Root component
├── main.tsx      # Entry point
└── types.ts      # TypeScript types
```

## Code Style

- TypeScript strict mode
- Prettier with project config (`.prettierrc`)
- Run `npm run format` before committing
