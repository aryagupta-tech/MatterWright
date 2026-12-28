# What it supports

## Devices

| Area | Supported |
| --- | --- |
| Kinds | Desk controllers, keyboards and number pads, sensor displays, environment monitors, light accessories |
| Controls | Up to 12 buttons or mechanical keys, 2 knobs, 6 lights, 1 small OLED, 1 temperature and humidity sensor, 1 light sensor, 1 buzzer |
| Keyboards | 20-key number pad, 40, 44, 48 or 60 keys, with up to 2 knobs. Details below |
| Power | USB 5 V, 3.3 V logic |
| Controller | Raspberry Pi Pico, Seeed XIAO RP2040, Waveshare RP2040-Zero, Adafruit KB2040 or SparkFun Pro Micro RP2040, as a module on the board. Ask for one by name, for USB-C, or for the cheapest or smallest |
| Board | Two layers, routed automatically |
| Enclosure | Printed two-part case: soft, crisp, wedge, two-tone tray or ribbed. Optional single-colour lid decal as SVG. Adjustable board size, control placement and corner radius. Materials include PLA, PETG, SLS or MJF nylon |
| Firmware | USB keyboard and media keys, display pages, climate sensor, room brightness, a short beep at start and at every press, light effects; full C source included |
| Languages | Text in 23, voice in 11 |

Anything else is named as such, with the nearest thing that can be made.

## Light sensor and buzzer

- **Light sensor:** an Adafruit BH1750 module under a 6 mm window in the lid. It shows the light that comes through the window, so it tells brighter from darker. It is not a calibrated meter.
- **Buzzer:** a TDK PS1240P02BT that beeps at 4 kHz, once at start and once at every press. No melodies, and no alarm that depends on a reading.
- **Not tested on a real device:** how loud the buzzer is and how much light reaches the sensor inside the case.

## Keyboards

| Layout | Grid | Extra layers | Case width | Case can be printed |
| --- | --- | --- | --- | --- |
| Number pad, 20 keys | 5 rows of 4 | none | 85 mm | at home or by a service |
| 40 keys | 4 rows of 10 | numbers, function | 199 mm | at home or by a service |
| 44 keys | 4 rows of 11 | numbers, function | 218 mm | at home (220 mm bed) or by a service |
| 48 keys | 4 rows of 12 | numbers, function | 237 mm | in nylon by a service |
| 60 keys | 5 rows of 12 | symbols, function | 237 mm | in nylon by a service |

- **Largest size: 60 keys.** On a home printer the largest is 44 keys. A wider case is refused with the reason, or made for a nylon process with a 300 mm bed. It is never split into parts.
- **Every key is one unit wide, in straight columns 19.05 mm apart.** Keys of 2 units and more need stabilisers. The catalog has none yet: the sources opened so far gave a drawing of the stabiliser but no price for a few pieces, and no wide keycap with a dimensioned drawing. So the space bar is two or three ordinary keys, and a 60% keyboard here has 60 equal keys, not the usual 61 of mixed widths.
- **Each key has its own diode.** Any combination of keys is read correctly. A report to the computer carries six keys and all modifiers; when a seventh is pressed, the oldest six stay.
- **Up to three layers above the main one** in the design format. The ready layouts use two.
- **Controller:** the Raspberry Pi Pico fits every layout with up to two knobs. The Adafruit KB2040 and SparkFun Pro Micro RP2040 fit every layout with one knob. The Waveshare RP2040-Zero has pins for the number pad with a knob, and for 40 or 44 keys without one. The XIAO RP2040 fits the number pad without a knob. A number pad is wide enough for one knob, the other layouts for two.
- **Switches:** Cherry MX2A clipped into a printed plate that stands on the board and is held from below at most 12.3 mm from any key. No screen, lights, sensor or buzzer on a keyboard yet.
- **Not tested on a real device:** how the switches hold in a printed plate, how the keys feel and sound, and whether long prints stay flat.

The switch plate fixes the key positions. Free placement and lid printing are unavailable for keyboards. A layout change replaces key assignments.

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
