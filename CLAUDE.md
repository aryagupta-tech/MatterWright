# MatterWright: rules for contributors (human or agent)

- **Truth.** Never invent part numbers, prices, measurements or results. A check that did not run is `NOT_RUN`. Fixtures and mocks are labelled `synthetic`.
- **One source of truth.** Artifacts derive from `Design` (packages/ir). Changes go through `Operation`. Results never live in the design.
- **Generation never verifies itself.** `packages/verify` and `verify.*` engine kinds must not import from `packages/engine` or reuse generator code paths.
- **TypeScript runs directly on Node 24+** (type stripping): import with `.ts` extensions, erasable syntax only (no enums, no parameter properties). `npm run typecheck`, `npm test`.
- **Engines** run in containers with no network, non-root, read-only root. Contract: `packages/ir/src/engine-protocol.ts`, `workers/common`.
- **This machine is small (16 GB shared).** Wrap image builds and engine runs in `scripts/heavy.sh`. Remove containers and images you no longer need. Do not touch containers you did not start.
- **Secrets** live only in `.env`. Never print them.
- UI copy: sentence case, plain words, no exclamation marks.
