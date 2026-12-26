# Architecture

## The idea

A model turns words into a **proposal**. Ordinary code turns the proposal into one design document. Real engineering tools build files from that document. Other code, which never sees how the files were made, measures them. A gate then reads the measurements. No step can mark its own work as good.

```mermaid
flowchart LR
  U["Words, voice or a control"] --> AI["Sarvam models<br/>read the request"]
  AI --> SPEC["Requirements<br/>with sources"]
  SPEC --> PLAN["Planner<br/>feasible designs only"]
  PLAN --> IR[("Hardware IR<br/>one hashed revision")]
  OP["Operation<br/>chat, control, repair, agent"] --> IR
  IR --> G["Generators<br/>KiCad, CadQuery, Pico SDK"]
  G --> F["Files"]
  F --> V["Independent checks<br/>ERC, DRC, copper, geometry, emulator, ngspice"]
  IR --> V
  V --> E[("Evidence")]
  E --> GATE["Release gate"]
  P["People<br/>approvals, bench results"] --> GATE
```

## What runs

```mermaid
flowchart TB
  B["Browser"] --> W["web: Next.js studio"]
  W -->|same-origin proxy| A["api: control plane"]
  A --> DB[("Postgres")]
  A --> S3[("S3 store<br/>files by SHA-256")]
  A --> SV["Sarvam API"]
  A <-->|spool volume| EDA["engine-eda<br/>no network"]
  A <-->|spool volume| CAD["engine-cad<br/>no network"]
  A <-->|spool volume| FW["engine-firmware<br/>no network"]
```

| Path | Role | May import |
| --- | --- | --- |
| `packages/ir` | Design schema, operations, evidence, build graph, API types | nothing of ours |
| `packages/catalog` | Parts with sources and review states | `ir` |
| `packages/ai` | The only code that talks to a model provider | `ir`, `catalog` |
| `packages/engine` | Planner, layout, wiring, operations, repair | `ir`, `catalog` |
| `packages/verify` | Checks and the release gate | `ir` only, never `engine` |
| `packages/emulator` | Runs a compiled binary on an emulated RP2040 with a USB host, display and sensor | nothing of ours |
| `apps/api` | Accounts, projects, orchestration, prototypes, quotes | all packages |
| `apps/web` | Studio | `ir` types, `emulator` |
| `workers/*` | Engines in locked containers | the design document only |

A test fails if `packages/verify` ever imports from `packages/engine`.

## From a sentence to a checked design

1. **Language.** The script of the text decides the language. Text that is not English is translated by Sarvam-Translate; Indian languages typed in Latin letters go through Mayura. The original words are kept.
2. **Envelope.** Fixed rules refuse prohibited devices first. Prism answers short yes or no questions for what rules cannot see. Either can refuse; neither can overrule the other's refusal.
3. **Requirements.** Sarvam 105B fills a strict schema. Every requirement keeps the words it came from, the answer to a question, or is marked as an assumption. Numbers that do not appear in the request are dropped.
4. **Questions.** Only what changes the design is asked.
5. **Candidates.** Plain code combines verified parts and layouts, estimates size and cost, and reports why any combination does not fit. No model is involved.
6. **Revision 1.** The chosen candidate becomes a `Design`, is hashed, and builds.

## Building

`packages/ir/src/graph.ts` lists fifteen steps. Each declares the parts of the design it reads and the steps it needs. Its input key is a hash over exactly those, the engine version and the step's own revision.

- Same key: the stored result is still true and is reused.
- Different key: the step runs again, and evidence under the old key no longer counts.

This is why changing a colour rebuilds almost nothing, and why the preview of a change can say in advance which steps will run.

The orchestrator keeps all state in Postgres. For engine steps it writes a job folder to a shared volume and renames it into place. The engine claims it, works in a scratch folder, and renames the result back. A crash at any point leaves either the old state or the new one. Failures of the machinery (killed, out of memory, timed out) are retried up to three times. Failures of the design are not retried; they become evidence.

Everything an engine writes is treated as hostile: names are checked, links refused, sizes limited and every hash recomputed before a file is stored.

## Changing a design

Chat, the visual controls, the repair loop and outside agents all produce the same `Operation` list. An operation is previewed first: what changes, how cost and size move, which steps run again. Accepting it needs the version it was made for, so two people cannot overwrite each other. The repair loop may not change a requirement.

## Decisions worth knowing

| Decision | Why |
| --- | --- |
| Compose verified blocks instead of letting a model draw circuits | A circuit that was guessed cannot be trusted, and checks catch only what they look for |
| One document, all files derived | Schematic, board, case and firmware cannot drift apart |
| Files stored by hash | A revision's files can be proven unchanged |
| File spool between API and engines | Engines need no network at all, not even to our own services |
| TypeScript runs directly on Node 24 | No build step for the API |
| Real binary in an emulator, not a mock-up of the behaviour | The keypress in "Try it" comes from the same file you would flash |
