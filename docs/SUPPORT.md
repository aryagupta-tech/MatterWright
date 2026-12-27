# What it supports

## Devices

| Area | Supported |
| --- | --- |
| Kinds | Desk controllers, sensor displays, environment monitors, light accessories |
| Controls | Up to 12 buttons or mechanical keys, 2 knobs, 6 lights, 1 small OLED, 1 temperature and humidity sensor |
| Power | USB 5 V, 3.3 V logic |
| Controller | Raspberry Pi Pico or Seeed XIAO RP2040, as a module on the board |
| Board | Two layers, routed automatically |
| Enclosure | Printed two-part case: soft, crisp, wedge, two-tone tray or ribbed. Optional single-colour lid decal as SVG. Adjustable board size, control placement and corner radius. Materials include PLA, PETG, SLS or MJF nylon |
| Firmware | USB keyboard and media keys, display pages, climate sensor, light effects; full C source included |
| Languages | Text in 23, voice in 11 |

Anything else is named as such, with the nearest thing that can be made.

## Toolchain

| Tool | Version | Used for |
| --- | --- | --- |
| KiCad | 9.0.2 | Schematic, board, ERC, DRC, fabrication files |
| Freerouting | 2.6.0 | Routing |
| ngspice | 44.2 | Circuit simulation |
| CadQuery with OpenCascade | 2.8.0, OCP 7.9.3 | Enclosure and geometry checks |
| trimesh | 5.2.6 | Mesh checks |
| Pico SDK, Arm GCC | 2.3.1, 14.2 | Firmware |
| rp2040js | 1.4.4 | Firmware emulation in checks and in the browser |

## Outputs

KiCad 9 project, Gerber and drill files, placement and parts lists, STEP, STL, UF2 firmware, firmware source, and an evidence file for every check.

## Making it

| Step | How it works today |
| --- | --- |
| Prices | Read from supplier pages, each with its date, and shown in rupees at one planning rate |
| Quotes | A practice supplier, always marked as simulated, or a real supplier whose written answer a person enters |
| Orders | A person confirms them and sends them; the platform freezes the exact files and keeps the record |
| Physical tests | A test plan made from the requirements; results are typed or spoken in by the person at the bench |
| Production | Kept closed until manufacturing, safety and regulatory approvals exist outside the platform |
