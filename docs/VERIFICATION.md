# Checks and release gates

## Levels

| Level | Needs | What it does not mean |
| --- | --- | --- |
| Draft | nothing | |
| Design checked | Every mandatory check passed on this exact version | That it works when built |
| Prototype approved | A person with the reviewer or owner role approved this version in a signed-in session | That it was tested |
| Physically tested | One prototype of this version passed every step of the test plan with real measurements, and no other prototype of it failed one | That it may be sold |
| Production released | Not available. The platform has no manufacturing, safety or regulatory approval process | |

The gate is a pure function ([`packages/verify/src/gate.ts`](../packages/verify/src/gate.ts)) over the version, its evidence, approvals and physical results. It has no override. It blocks on missing, stale, failed, unsupported and synthetic evidence, and on any failure even in a check that is not mandatory. API keys cannot approve.

## What is checked, and with what

| Area | Checks | Tool | Cannot tell you |
| --- | --- | --- | --- |
| Requirements | Counts, size, cost, voltage, current, keyboard, switch type | Our checker, with sizes measured on the exported case | Whether it is pleasant to use |
| Electrical | Verified parts, complete wiring, pin functions, supply ranges, power budget, logic levels, I²C addresses and pull-ups | Our checker, from catalog limits | Noise, temperature, radio emissions |
| Schematic | Electrical rules | KiCad 9 ERC | |
| Board | Design rules, unrouted connections, match with schematic | KiCad 9 DRC | Solder quality |
| Copper | Every net connected, no shorts, all parts present | Our reader of the finished board file, separate from the generator | |
| Enclosure | Valid solids, watertight meshes, collisions, clearances, openings, wall thickness, printer size, assembly order | OpenCascade and trimesh, on the exported STEP and STL | Strength, warping, real print tolerances |
| Circuit | I²C rise time, light current, button settling | ngspice 44 | Behaviour of parts without a model |
| Firmware | Boots, right pins, button presses, knob, display pixels, sensor readings, lights | The compiled binary on an emulated RP2040 with a USB host | Real timing, power, or silicon faults |
| Consistency | Schematic, placement, firmware settings and enclosure all agree with the IR | Our checker | |

Compiling is recorded, but it is not counted as working. A 3D model is not counted as fitting.

## Physical tests

The test plan is made from the requirements of the version. Each result needs a prototype serial, the exact version, an observation, the conditions and, where it applies, a value, an instrument and its calibration date. A reading from an instrument with no valid calibration date is kept but does not count. The simulated run exists to show the workflow. Its results are stored as synthetic, shown as simulated, and the gate names them as the reason it stays closed.

## When a check fails

`Ask for a repair` proposes operations that address the failure, for example a thicker wall. A proposal is previewed like any other change and must pass every check itself. It may not relax a requirement. When no repair is known the platform says so.
