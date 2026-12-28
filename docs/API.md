# API v1

Base path `/api/v1`. Authenticate with the `mw_session` cookie (studio) or `Authorization: Bearer mwk_…` (agents).
Response types are in [`packages/ir/src/api.ts`](../packages/ir/src/api.ts). Errors are `{ "error": { code, message, details? } }`.
Every mutating call except those on `/keys` accepts `Idempotency-Key`. Calls that build on a revision take `expectedHead` and return `409 stale_head` if it moved.

| Method and path | Body → Response |
| --- | --- |
| `POST /auth/signup` | `{email,password,name}` → `Me` |
| `POST /auth/login` | `{email,password}` → `Me` |
| `POST /auth/guest` | → `Me` (private workspace, kept 30 days). The studio starts one by itself; it has no sign-in page |
| `POST /auth/logout` | → `204` |
| `GET /me` | → `Me` |
| `GET /usage` | → AI calls and cost of this workspace, by service |
| `GET /status` | → engines, queue and counters |
| `GET /healthz` (no `/api/v1`) | public → `{ok}` |
| `GET /capabilities` | public → supported device classes, blocks, limits, tools, prohibited categories, languages, approval rules |
| `GET /catalog/parts?q=` · `GET /catalog/parts/:id` | → `{parts: Part[]}` · `Part` |
| `GET /catalog/parts/:id/alternatives` | → verified parts of the same kind |
| `GET·POST /datasheets` · `GET /datasheets/:id` | multipart `file` (PDF, ≤12 pages), `partId?` → `DatasheetView` (status `reading`, then `review` or `failed`) |
| `POST /datasheets/:id/facts/:fact/review` | `{decision: "confirmed" \| "rejected"}` → `DatasheetView` (signed-in people only) |
| `GET /modules` | → `{modules}` |
| `POST /voice/transcribe` | multipart `audio` (≤30 s) → `{text, language, english}` |
| `POST /voice/speak` | `{text, language}` → `audio/mpeg`; `text` is English and is translated first when `language` is not `en-IN` |
| `POST /voice/note` | multipart `audio` → `{transcript, observation, value, note}` for a bench result |
| `GET /projects` · `POST /projects` | → `{projects: ProjectCard[]}` · `{text, language?, channel?}` → `ProjectView` (stage `compiling`) |
| `GET /projects/:id` · `DELETE` | → `ProjectView` · `204` (owner) |
| `POST /projects/:id/retry` | → `ProjectView`; reads the request again after a failure |
| `GET /projects/:id/events` | Server-sent events, `data:` = `ProjectEvent` |
| `POST /projects/:id/answers` | `{answers:[{questionId,value}]}` → `ProjectView` |
| `POST /projects/:id/candidates/:candidateId/select` | → `RevisionView` (starts the build) |
| `POST /projects/:id/messages` | `{text, language?}` → `{message: MessageView, proposal: ProposalView \| null}` |
| `POST /projects/:id/proposals` | `{operations: Operation[], expectedHead}` → `ProposalView` (preview only) |
| `GET /proposals/:id` | → `ProposalView` |
| `POST /proposals/:id/accept` · `/reject` | `{expectedHead}` → `RevisionView` · `ProposalView` |
| `POST /projects/:id/duplicate` | → `ProjectView` |
| `GET·POST /projects/:id/members` | `{email, role}` → `{members}` |
| `DELETE /projects/:id/members/:user` | → `204`; the owner removes anyone, everyone else only themselves (signed-in people only) |
| `GET /revisions/:id` | → `RevisionView` |
| `GET /revisions/:id/check-report` | → Markdown download with the release level, blockers and latest digital results for the current inputs. Stale and synthetic records are listed separately. |
| `POST /revisions/:id/build` · `/cancel` | resume or cancel → `RevisionView` |
| `POST /revisions/:id/repair` | → `{proposals: ProposalView[], unrepairable: string[]}` |
| `GET /revisions/:id/compare/:otherId` | → `{diff, deltas, checks:[{checkId, before, after}]}` |
| `GET /artifacts/:id/content` | → bytes |
| `GET /revisions/:id/test-plan` | → `{procedures: TestProcedure[]}` |
| `POST /revisions/:id/approvals` | `{statement, scope}` → `GateView` (named reviewer or owner with an active operator-issued credential, session only) |
| `GET·POST /projects/:id/prototypes` | `{serial, revisionId}` → `{prototypes}` · `PrototypeView` |
| `POST /prototypes/:id/results` | `{procedureId, value?, observation, pass?, instrument?, calibrationDue?, conditions}` → `PrototypeView` (named operator session and matching firmware required). To attach a photo, send a form with this JSON in `reading` and a PNG or JPEG up to 8 MB in `file` |
| `GET /prototypes/:id/results/:result/capture` | The attached photo, for project members only. The result carries its `capture.sha256` |
| `POST /prototypes/:id/synthetic-run` | → `PrototypeView`; results are marked synthetic and never count |
| `GET·POST /revisions/:id/quotes` | `{quantity, providerId}` → `{quotes}` · `QuoteView` |
| `POST /quotes/:id/record` | the supplier's real answer, entered by a person → `QuoteView` |
| `POST /quotes/:id/request` · `/approve` | → `QuoteView` |
| `GET /projects/:id/orders` · `POST /quotes/:id/order` | `{confirm: "ORDER"}` → `OrderView` |
| `POST /orders/:id/transition` | `{to, note}` → `OrderView` |
| `GET·POST /keys` · `DELETE /keys/:id` | `{name, scopes}` → key shown once |

## Prototype reviews

Read `Me.user.qualifiedReviewer` and `GET /capabilities` for eligibility and limits. Project owners can grant the reviewer role only to enrolled accounts. Every decision is enforced again on the server. Review covers the immutable revision and the engineering ZIP hash. Previous approvals without a hash need fresh review. Manual quote requests cover one unit. Simulation is clearly labeled and makes no purchase. See [release rules](VERIFICATION.md#what-a-review-covers).

## Limits

| What | Limit |
| --- | --- |
| Any signed-in caller | 1200 requests a minute |
| New projects | 20 per 10 minutes per workspace |
| Chat messages | 30 a minute per workspace |
| Builds started | 60 an hour per account, 20 for a guest |
| Datasheets | 10 per 10 minutes per workspace |
| Datasheets kept | 100 per workspace, 5 for a guest |
| Uploads | 30 a minute per workspace, 6 at once for the whole site |
| Project lists | 60 a minute per account |
| Builds running together | 3 per workspace; more wait their turn |
| Request size | 64 KB; 11 MB for recordings and datasheets, and at most 8 MB for the datasheet itself |

Over a limit the answer is `429` with code `rate_limited`.

## Example: an agent designs something

Make a key in Settings, then:

```sh
H="authorization: Bearer $MW_KEY"; B=http://localhost:8787/api/v1
P=$(curl -s -H "$H" -H 'content-type: application/json' -d '{"text":"A USB pad with 6 buttons and a knob"}' $B/projects | jq -r .id)
curl -s -H "$H" $B/projects/$P | jq '.stage, .candidates[] | {id,name,feasible}?'   # until the stage is "choosing"
curl -s -H "$H" -X POST $B/projects/$P/candidates/$CANDIDATE/select | jq '.id, .status'
curl -s -H "$H" $B/revisions/$REVISION | jq '.level, .gate.blockers'
```

A key can design. It cannot change what was asked for, approve, record a physical test or order.
