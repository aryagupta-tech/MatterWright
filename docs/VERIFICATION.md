# Checks and release gates

## Levels

| Level | Needs | What it does not mean |
| --- | --- | --- |
| Draft | nothing | |
| Design checked | Every mandatory check passed on this exact version | That it works when built |
| Prototype approved | A qualified reviewer approved this exact version and package in a named session | That it was tested |
| Physically tested | One prototype of this version passed every step of the test plan with real measurements, and no other prototype of it failed one | That it may be sold |
| Production released | Not available. The platform has no manufacturing, safety or regulatory approval process | |

The gate is a pure function ([`packages/verify/src/gate.ts`](../packages/verify/src/gate.ts)) over the version, its evidence, approvals and physical results. It has no override. It blocks on missing, stale, failed, unsupported and synthetic evidence, and on any failure even in a check that is not mandatory. API keys cannot approve.

## What is checked, and with what

| Area | Checks | Tool | Cannot tell you |
| --- | --- | --- | --- |
| Requirements | Counts, size, cost, voltage, current, keyboard, switch type | Our checker, with sizes measured on the exported case | Whether it is pleasant to use |
| Electrical | Verified parts, complete wiring, pin functions, supply ranges, power budget, logic levels, I²C data and clock wiring, drivers, addresses, pull-ups and bus speed, buzzer voltage and pin current | Our checker, from catalog limits | Noise, temperature, radio emissions |
| Schematic | Electrical rules | KiCad 9 ERC | |
| Board | Design rules, unrouted connections, match with schematic | KiCad 9 DRC | Solder quality |
| Copper | Every net connected, no shorts, all parts present | Our reader of the finished board file, separate from the generator | |
| Enclosure | Valid solids, watertight meshes, collisions, clearances, openings, wall thickness, printer size, assembly order | OpenCascade and trimesh, on the exported STEP and STL | Strength, warping, real print tolerances |
| Circuit | I²C rise time, light current, button settling | ngspice 44 | Behaviour of parts without a model |
| Firmware | Boots, right pins, button presses, knob, display pixels, sensor readings, lights, buzzer tone and length | The compiled binary on an emulated RP2040 with a USB host | Real timing, power, or silicon faults |
| Consistency | Schematic, placement, firmware settings and enclosure all agree with the IR | Our checker | |

A keyboard has six more mandatory checks. Other devices do not list them.

| Check | What it does | Tool | Cannot tell you |
| --- | --- | --- | --- |
| `elec.matrix` | Follows the nets: each key between one row and one column through its own diode, all diodes the way the firmware scans, no two keys at one crossing | Our checker | |
| `sim.matrix_scan` | Worst voltage of a released and of a pressed key at the moment it is read, with data sheet limits at their bad end | ngspice | The real capacitance of the tracks, which is estimated |
| `fw.matrix` | Holds every corner combination that would make a fourth key appear, six keys with all modifiers, and every key on every layer. Runs again with the diodes removed and reversed, and must see the fault | The compiled binary, with switches and diodes modelled from the nets | How long real lines take to settle |
| `mech.key_plate` | Every switch passes its cutout and rests on a plate of the right thickness; the plate is printable and touches nothing else | OpenCascade and trimesh, on the exported files | How firmly the clips hold in printed plastic |
| `mech.key_support` | Every key within 15 mm of a point where plate, board and base stand on each other, and the bend under a hard keystroke | Exported meshes and a beam formula | Feel and sound |
| `x.key_spacing` | Keys sit 19.05 mm apart in the exported placement file | Our checker | |

Compiling is recorded, but it is not counted as working. A 3D model is not counted as fitting.

## Physical tests

The test plan is made from the requirements of the version. Each result needs a prototype serial, the exact version, an observation, the conditions and, where it applies, a value, an instrument and its calibration date. A reading from an instrument with no valid calibration date is kept but does not count. The simulated run exists to show the workflow. Its results are stored as synthetic, shown as simulated, and the gate names them as the reason it stays closed.

A result can carry a photo or an instrument screenshot. It is stored unchanged with its SHA-256, including any location data in the file, and only project members can open it. It supports the reading and does not decide the result. The database refuses changes to a saved result or to the version and firmware of a prototype. A mistake is corrected by recording a new result. A project can hold 128 MB of attachments.

## When a check fails

`Ask for a repair` proposes operations that address the failure, for example a thicker wall. A proposal is previewed like any other change and must pass every check itself. It may not relax a requirement. When no repair is known the platform says so.

## What a review covers

The server checks each expected build step and its input key. A named human reviewer with a current operator-issued credential and the owner or reviewer role must approve the exact revision and engineering ZIP. The credential must cover the review date and still be valid. Session guests and API keys cannot approve. See [reviewer enrollment](DEPLOYMENT.md#enrolling-a-prototype-reviewer).

Estimates remain available without approval. Requests for manual supplier quotes are limited to one prototype. Requesting a quote freezes the package hash. Recording a supplier reply, approving a quote and recording an order recheck the gate and that hash. A quote must still be valid when approved and ordered. Nothing here contacts a supplier.

Physical results require a named operator, matching revision and firmware, and one serial number that passes the full plan. Width, depth and height have separate limits when specified. A newer valid passing result for another serial cannot clear a failure. Manual entries are operator reports. The system cannot independently authenticate the measurement.
