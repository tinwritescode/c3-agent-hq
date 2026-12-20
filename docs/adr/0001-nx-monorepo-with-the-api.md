# One Nx monorepo for the API, web app, docs and Go engine

The web app (TanStack Start) lives in the same repo as the NestJS API instead of its own repo, managed by Nx, and the repo is renamed from `c3-nest` to `c3-ts`. One repo lets a contract change in the API break the web app's typecheck in the same pull request, and lets Nx module boundaries enforce which code may import which. Go C3 stays a separate repo.
