# Hardware IR

The IR is one JSON document per design version, defined in [`packages/ir/src/design.ts`](../packages/ir/src/design.ts) with zod. The current version is `1.0.0`. Everything the platform exports is derived from it.

Units are millimetres, volts, milliamps, US dollars and degrees. People see amounts in rupees, converted at one planning rate in [`money.ts`](../packages/ir/src/money.ts). On the board, x points right, y points down and rotation is counter-clockwise, as in KiCad. In the enclosure, y is flipped and z rises from the top face of the board.

## Sections

| Section | Holds | Read by |
| --- | --- | --- |
| `product` | Name, summary, device class | package |
| `intent` | The original words, their language, the English version, text or voice | people |
| `requirements` | What must be true, with its source, limit, priority and deciding checks | acceptance checks, gate |
| `architecture` | Blocks, power domains, interfaces | electrical checks, simulation |
| `parts` | A frozen copy of every catalog part used | everything |
| `components` | References such as `SW1`, each with its part and label | schematic, board |
| `nets` | Which pin connects to which | schematic, board, simulation |
| `board` | Outline, holes, placements, fabrication rules | board, enclosure |
| `mechanical` | Wall, corners, tilt, colour, process, fastener | enclosure |
| `firmware` | Pins, bindings, display, sensors, lights | firmware |
| `manufacturing` | Quantity and cost lines | cost, quotes |
| `accessories` | Keycaps, knobs, screws | enclosure, parts list |

Reading a document also checks that references resolve: every component's part exists, every net pin exists, no pin sits on two nets. Engineering faults, such as a net with one end, are left for the checks to report.

Results are never stored in the design. Evidence, files and approvals point at its hash, so nothing a check produces can change what it checked.

## Versions

- A version is immutable. Its hash is SHA-256 over canonical JSON (sorted keys, no `undefined`, no non-finite numbers).
- A project has a head. Each new version names its parent and the operations that made it.
- Catalog parts are copied in, so a later catalog change never alters an old design.
- Accepting a change needs `expectedHead`. If someone else moved it, the answer is `409 stale_head` and nothing changes.
- Older versions stay readable, comparable and downloadable. History is not rewritten. There is no restore button yet: undo a change with another change.

## Operations

The only way to change a design. Defined in [`packages/ir/src/ops.ts`](../packages/ir/src/ops.ts), published as JSON Schema in `GET /api/v1/capabilities`.

`set_button_count`, `set_encoder_count`, `set_led_count`, `set_display`, `set_env_sensor`, `swap_part`, `set_layout`, `set_mechanical`, `set_binding`, `set_label`, `set_display_title`, `set_led_mode`, `rename_product`, `set_quantity`, and `set_requirement_value`, which an API key and the repair loop may not use.

## Evidence

Each check stores a result, how it was obtained, what was measured against which limit, the tool and its version, assumptions, limitations, and the hash of its inputs.

| Result | Meaning |
| --- | --- |
| `PASS` | It ran and met the limit |
| `FAIL` | It ran and did not |
| `NOT_RUN` | It did not run |
| `UNSUPPORTED` | The tools here cannot decide it |
| `REVIEW_REQUIRED` | A person has to judge it |

Only a live `PASS` with the current input key counts. `origin: "synthetic"` marks fixtures and simulated data, which never count.

## Changing the schema

Add optional fields freely. For anything else raise `IR_VERSION`, write a function from the old document to the new one, and create a new version with it. Never edit stored documents, because their hashes are referenced by evidence and approvals. When a build step's own logic changes, raise its `rev` in `graph.ts` so cached results are not reused.
