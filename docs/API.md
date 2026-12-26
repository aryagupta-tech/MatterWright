# API v1

Base path `/api/v1`. Authenticate with the `mw_session` cookie (studio) or `Authorization: Bearer mwk_…` (agents).
Response types are in [`packages/ir/src/api.ts`](../packages/ir/src/api.ts). Errors are `{ "error": { code, message, details? } }`.
Every mutating call accepts `Idempotency-Key`. Calls that build on a revision take `expectedHead` and return `409 stale_head` if it moved.

| Method and path | Body → Response |
| --- | --- |
| `POST /auth/signup` | `{email,password,name}` → `Me` |
| `POST /auth/login` | `{email,password}` → `Me` |
| `POST /auth/guest` | → `Me` (isolated workspace, expires) |
| `POST /auth/logout` | → `204` |
| `GET /me` | → `Me` |
| `GET /capabilities` | public → supported device classes, blocks, limits, tools, prohibited categories, languages, approval rules |
| `GET /catalog/parts?q=` · `GET /catalog/parts/:id` | → `{parts: Part[]}` · `Part` |
| `GET /modules` | → `{modules}` |
| `POST /voice/transcribe` | multipart `audio` (≤30 s) → `{text, language, english}` |
| `POST /voice/speak` | `{text, language}` → `audio/wav`; `text` is English and is translated first when `language` is not `en-IN` |
| `GET /projects` · `POST /projects` | → `{projects: ProjectCard[]}` · `{text, language?, channel?}` → `ProjectView` (stage `compiling`) |
| `GET /projects/:id` | → `ProjectView` |
| `GET /projects/:id/events` | Server-sent events, `data:` = `ProjectEvent` |
| `POST /projects/:id/answers` | `{answers:[{questionId,value}]}` → `ProjectView` |
| `POST /projects/:id/candidates/:candidateId/select` | → `RevisionView` (starts the build) |
| `POST /projects/:id/messages` | `{text, language?}` → `{message: MessageView, proposal: ProposalView \| null}` |
| `POST /projects/:id/proposals` | `{operations: Operation[], expectedHead}` → `ProposalView` (preview only) |
| `POST /proposals/:id/accept` · `/reject` | `{expectedHead}` → `RevisionView` · `ProposalView` |
| `POST /projects/:id/duplicate` | → `ProjectView` |
| `GET·POST /projects/:id/members` | `{email, role}` → `{members}` |
| `GET /revisions/:id` | → `RevisionView` |
| `POST /revisions/:id/build` · `/cancel` | resume or cancel → `RevisionView` |
| `POST /revisions/:id/repair` | → `{proposals: ProposalView[], unrepairable: string[]}` |
| `GET /revisions/:id/compare/:otherId` | → `{diff, deltas, checks:[{checkId, before, after}]}` |
| `GET /artifacts/:id/content` | → bytes |
| `GET /revisions/:id/test-plan` | → `{procedures: TestProcedure[]}` |
| `POST /revisions/:id/approvals` | `{statement, scope}` → `GateView` (reviewer or owner; human sessions only) |
| `GET·POST /projects/:id/prototypes` | `{serial, revisionId}` → `{prototypes}` · `PrototypeView` |
| `POST /prototypes/:id/results` | `{procedureId, value?, observation, pass?, instrument?, calibrationDue?, conditions}` → `PrototypeView` |
| `POST /prototypes/:id/synthetic-run` | → `PrototypeView`; results are marked synthetic and never count |
| `GET·POST /revisions/:id/quotes` | `{quantity, providerId}` → `{quotes}` · `QuoteView` |
| `POST /quotes/:id/request` · `/approve` | → `QuoteView` |
| `GET /projects/:id/orders` · `POST /quotes/:id/order` | `{confirm: "ORDER"}` → `OrderView` |
| `POST /orders/:id/transition` | `{to, note}` → `OrderView` |
| `GET·POST /keys` · `DELETE /keys/:id` | `{name, scopes}` → key shown once |
