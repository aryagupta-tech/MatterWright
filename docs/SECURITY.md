# Security

## What we protect

Private designs, accounts, the Sarvam key, the machine that runs the engines, and the truth of the evidence.

## Threats and answers

| Threat | Answer | Tested by |
| --- | --- | --- |
| A design or generated code attacks the engine host | Engines have no network, a read-only root, a non-root user, no capabilities, no new privileges, and limits on memory, CPU, processes, time and file size. They hold no secrets and mount only their own spool | Worker tests, `scripts/drills.ts` |
| An engine returns harmful files | Names are checked, links refused at every level, sizes limited, hashes recomputed, results parsed with a schema | API tests |
| One customer reads another's work | Every query goes through project access. Unknown and forbidden look the same. The step cache is per workspace | API tests, drill, browser test |
| Text in a request or datasheet steers the model | Model output is only data in a fixed schema. It can pick from known operations and parts. It cannot run anything, approve, order, or change evidence. Everything is previewed | AI tests |
| A model invents a part, price or number | Parts and prices come from the catalog. Numbers not present in the request are dropped. Datasheet values must be found in the text of the page they cite, and a person confirms them | AI and catalog tests |
| Simulated results used as proof | Origin is stored with the result and the gate ignores anything not live or physical | Gate tests, drill |
| A visitor approves their own build | Named session, project role, independent operator credential and matching revision and package hashes are required. No self-enrollment endpoint exists. | API tests and offline drills |
| An attached photo carries something harmful | Only files that begin as PNG or JPEG are accepted, up to 8 MB. They are never parsed, and are served with a fixed type in a sandbox to project members | API tests |
| A saved reading is changed later | Database triggers refuse updates to results and prototypes. Deleting the whole project still removes them | API tests |
| Several units look like a single tested prototype | Keep results per serial, match firmware and revision, and require a named operator. The platform still depends on honest manual entry. | API and gate tests |
| An agent releases or buys something | API keys cannot approve, record physical tests or order. Ordering needs a person, an approved quote and the typed word ORDER | API tests |
| Someone runs up the AI bill | Budget per workspace, optional ceiling per day for the whole site, money set aside before each call so parallel calls cannot share it, sizes measured by the server and not taken from the caller, rate limits, cache by content | AI and API tests |
| Someone fills the memory or the build queue | Small body limit, files read only within a session and few at a time, a time limit on requests, three builds at a time per workspace taken in turn, project and datasheet limits | API tests |
| Cross-site requests | `SameSite=Lax`, HTTP-only cookie, origin check on every change | API tests |
| Stolen database | Passwords use scrypt. Sessions and API keys are stored only as hashes | |
| Password guessing | Limits per address and per account; the same work is done for unknown accounts | API tests |
| Prohibited devices | Rules and a model both have to let a request through | API tests, benchmark |

## Secrets

The Sarvam key is read from `.env`, which git ignores. Only the `api` container receives it. It is not logged, not returned by any route and not passed to engines. If a key leaks, make a new one in the Sarvam dashboard, change `.env` and run `docker compose up -d api`.

## Data sent to Sarvam

Requests, change messages, recordings and uploaded datasheets go to Sarvam's API to be processed. Account names, emails and finished designs are not sent. With no key set, nothing leaves the machine.

## Before a larger deployment

- Containers share the host kernel. For untrusted public use at scale, run engines under gVisor or in small virtual machines.
- Rate limits live in the memory of one API process.
- The studio has no sign-in: a browser session owns its projects. Accounts exist only in the API, without email verification, password reset or two-step sign-in.
- Uploaded PDFs are not scanned for malware. The server stores them and sends them to Document AI; it does not render them.
- No outside security review has been done.

Report a problem by opening a GitHub issue without details and asking for a private channel.
