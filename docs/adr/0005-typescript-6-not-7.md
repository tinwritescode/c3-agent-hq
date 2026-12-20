# Stay on TypeScript 6 until Nx supports 7

TypeScript 7 is released, but Nx 24 and its Vite plugin accept only TypeScript `^5.8 || ^6`, so the repo pins TypeScript 6.0. A non-blocking CI job typechecks with `tsgo` (TypeScript 7) so the upgrade can happen as soon as Nx allows it.
