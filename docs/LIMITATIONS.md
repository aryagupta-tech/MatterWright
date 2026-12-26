# What works, what does not

## Supported today

| Area | Supported | Not supported |
| --- | --- | --- |
| Devices | Desk controllers, sensor displays, environment monitors, light accessories | Anything else. The platform says so |
| Controls | Up to 12 buttons or mechanical keys, 2 knobs, 6 lights, 1 small OLED, 1 temperature and humidity sensor | Touch, motors, sound, cameras, wireless |
| Power | USB 5 V, 3.3 V logic | Batteries, mains, anything above 5 V |
| Controller | Raspberry Pi Pico, Seeed XIAO RP2040, as modules on the board | A bare chip design |
| Board | Two layers, through-hole and a few surface-mount parts, routed automatically | Impedance control, high speed, more layers |
| Enclosure | Printed two-part case: soft, crisp or wedge; PLA, PETG, SLS or MJF nylon | Injection moulding, metal, sealing against water |
| Firmware | C on the Pico SDK: USB keyboard and media keys, display pages, sensor, light effects | Writing arbitrary firmware. Settings and actions are editable; the source is included for you to change |
| Languages | Text in 23, voice in 11 | Mixed languages in one sentence work often, not always |

## Toolchain

| Tool | Version | Used for |
| --- | --- | --- |
| KiCad | 9.0.2 | Schematic, board, ERC, DRC, fabrication files |
| Freerouting | 2.6.0 | Routing |
| ngspice | 44.2 | Circuit simulation |
| CadQuery with OpenCascade | see `workers/cad/requirements.txt` | Enclosure and geometry checks |
| trimesh | see `workers/cad/requirements.txt` | Mesh checks |
| Pico SDK, Arm GCC | 2.3.1, Debian package | Firmware |
| rp2040js | see `package-lock.json` | Firmware emulation in checks and in the browser |

## Things to know before you build one

- **Nothing here has been built.** No board, print or finished device from this platform has been measured. "Design checked" means the digital checks passed.
- The catalog was compared with its sources by an automated researcher. No engineer has reviewed it. [What is not verified](CATALOG.md#what-is-not-verified) lists each doubt.
- Costs are estimates from listed part prices and planning formulas for the board and case. They leave out labour, shipping and tax.
- The climate sensor has no listed price that could be read, so a cost limit on a design with that sensor cannot be confirmed, and the platform says that instead of guessing.
- There is no simulation of strength, heat or radio emissions.
- Screw pilot holes and snap clearances depend on your printer. Print a corner first.

## Connections that are not real yet

| Connection | State |
| --- | --- |
| Suppliers | A simulated supplier, marked as such, and a manual path where a person enters the supplier's real answer. No order is ever sent |
| Payments | None |
| Live stock and prices | None. Prices carry the date they were read |
| Certification | None |
| Lab instruments | None. Bench results are entered by a person, typed or spoken |

Production release is closed for these reasons, and nothing in the platform can open it.

## Engineering debts

- One API process at a time. Rate limits and live events are held in its memory.
- No email verification, password reset or restore of an older version.
- The step cache and guest projects are never cleaned up automatically.
- The studio needs WebGL for the 3D view and shows a flat drawing without it.
