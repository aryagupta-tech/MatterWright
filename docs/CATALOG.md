# Component catalog

The catalog lives in `packages/catalog`. Each part is one JSON file in `packages/catalog/parts`, checked against the `Part` schema in `packages/ir/src/part.ts`. Custom footprints and symbols are in `workers/eda/lib`.

## How a value gets in

1. The source is opened and read: a manufacturer datasheet, a maker's design file, a library file or a supplier page. Search result text is not a source.
2. The value is stored with a provenance entry that names the source, the page or table, and a status.
   - `verified`: the value is printed in the source.
   - `derived`: the value was worked out from the source. The note says how.
   - `review_required`: the source is missing, unclear or contradicts itself. The note says what is needed.
3. PDFs and design files are kept outside the repository. The catalog stores their address, revision and sha256.

Nothing is filled in from memory. A value that no source gives is left out, or marked `review_required` if a design depends on it.

## Status

`DRAFT` → `REVIEW_REQUIRED` → `VERIFIED` → `DEPRECATED`, one step at a time, with a named reviewer (`transition` in `packages/catalog/src/index.ts`). `releaseBlockers(part)` lists every reason a part may not be used in a release: a wrong status, a critical field without a verified or derived source, missing pins, or specs that contradict each other.

`VERIFIED` here means that an automated catalog researcher compared the entry with its sources, on 2026-12-26 unless noted below. No human engineer has reviewed these parts, and no physical sample, board or print has been measured.

## Parts

Prices were read on the supplier page on 2026-12-26. "from 100" means the supplier sells no smaller quantity.

| Id | Part number | Status | Main source | Lowest quantity price |
| --- | --- | --- | --- | --- |
| `raspberry-pi-pico` | SC0915 | VERIFIED | Raspberry Pi Pico datasheet, STEP model | 4.00 USD, Adafruit |
| `seeed-xiao-rp2040` | 102010428 | VERIFIED | Seeed wiki, footprint, STEP model | 6.90 EUR, keycapsss (out of stock) |
| `cherry-mx2a-red` | MX2A-L1NW | VERIFIED | Cherry MX2A datasheet, MX catalog | 1.95 USD, SparkFun |
| `omron-b3f-4055` | B3F-4055 | VERIFIED | Omron B3F datasheet | 0.1391 USD from 5, LCSC |
| `alps-ec11e15244g1` | EC11E15244G1 | VERIFIED | Alps EC11E catalog | 2.414 USD, LCSC |
| `oled-dfrobot-dfr0650` | DFR0650 | VERIFIED | DFRobot drawing, DXF, schematic | 14.50 USD, DFRobot |
| `oled-adafruit-326` | 326 | VERIFIED | Adafruit board file, panel datasheet | 17.50 USD, Adafruit |
| `oled-adafruit-938` | 938 | REVIEW_REQUIRED | Adafruit board file, panel datasheet | 19.95 USD, Adafruit |
| `oled-hs96l03w2c03` | HS96L03W2C03 | REVIEW_REQUIRED | HS datasheet | 2.2312 USD, LCSC |
| `sensirion-sht40` | SHT40-AD1B-R2 | VERIFIED | Sensirion SHT4x datasheet V7.3 | none usable |
| `adafruit-bh1750-4681` | 4681 | VERIFIED | Adafruit board file, ROHM BH1750FVI datasheet | 4.50 USD, Adafruit |
| `tdk-ps1240p02bt` | PS1240P02BT | VERIFIED | TDK PS series datasheet | 1.50 USD, Adafruit |
| `led-green-5mm` | YSL-R531K3D-D2 | VERIFIED | Young Sun datasheet | 0.50 USD, SparkFun |
| `led-white-5mm` | F5-W | VERIFIED | SparkFun COM-531 datasheet | 1.25 USD, SparkFun |
| `ws2812-compatible-sk6812mini` | SK6812MINI | VERIFIED | OPSCO specification Rev. 01 | 0.495 USD from 10, Adafruit |
| `res-4k7` | RC0805FR-074K7L | VERIFIED | Yageo RC_L datasheet | 0.0029 USD from 100, LCSC |
| `res-330r` | RC0805FR-07330RL | VERIFIED | Yageo RC_L datasheet | 0.0047 USD from 100, LCSC |
| `diode-1n4148w` | 1N4148W-7-F | VERIFIED | Diodes Incorporated ds30086 Rev. 32-2 | 0.029 USD from 20, LCSC |
| `cap-100n` | CC0805KRX7R9BB104 | VERIFIED | Yageo X7R datasheet | 0.0123 USD from 50, LCSC (no stock) |
| `keycap-mx-1u-relegendable` | 5039 | VERIFIED | Adafruit product page | 0.495 USD from 10, Adafruit |
| `knob-aluminium-20mm-blue` | 5529 | VERIFIED | Adafruit product page | 2.95 USD, Adafruit |
| `screw-pa2-3x8` | PA2.3X8 | VERIFIED | Shuntian specification sheet | 0.0019 USD from 100, LCSC |

The diode, the plate cutout of `cherry-mx2a-red` and its contact resistance were read on 2026-12-27. The light sensor and the buzzer, with their prices, were read on 2026-12-28.

## Looked for and left out

- **Stabilisers and wide keycaps.** The Cherry MX catalog draws the G99-0742 stabiliser for 2-unit keys, but the search on 2026-12-27 found no price for a few pieces and no wide keycap with a dimensioned drawing. It was not exhaustive. So no layout uses a key of 2 units or more.

## What is not verified

- **`oled-hs96l03w2c03`.** The datasheet gives two different pin orders, and its 3.3 V supply limit leaves no margin on a 3.3 V rail. The controller is an SSD1315. Its command set matches the SSD1306 for the commands compared, but no hardware was tested.
- **`oled-adafruit-938`.** No source states the maximum supply current.
- **Assembly heights.** Controller boards and displays are assumed to sit on soldered 2.54 mm header strips. The Adafruit display is assumed to sit 3.2 mm above the board, because connectors on its underside are 2.95 mm high. Changing the assembly changes `body.z` and the USB height.
- **3.3 V output of the XIAO RP2040.** Seeed states no limit for external parts. The catalog uses 100 mA, worked out from the regulator's thermal data.
- **Maximum display current of the DFR0650.** The maker gives about 24 mA with every pixel on. The catalog uses 30 mA, with the margin taken from a panel of the same size.
- **Display supply range.** The makers of the DFR0650 and both Adafruit displays name 3.3 V and 5 V without a tolerance. These parts carry `supplyBasis: "nominal"`.
- **Buzzer.** TDK's site refused automated access, so the datasheet was read from the copy Adafruit publishes. It recommends a transistor to drive the part; here a pin drives it through 330 Ω, and no source gives the loudness for that. The size of the sound hole is not printed, so the 6 mm opening is a choice.
- **Current of the light sensor module.** Adafruit states none. 3 mA is worked out from the parts in its schematic, rounded up.
- **Light through the case.** The 6 mm window over the sensor is a choice. How much light it lets in has not been measured.
- **Future of the BH1750FVI.** Search results list the bare chip as no longer made. No source for that was opened. The module was in stock on 2026-12-28.
- **Encoder opening.** The bushing diameter of about 7 mm was scaled from the drawing, not printed.
- **Pilot hole of the enclosure screw.** 1.85 mm comes from a rule for a different thread form in ABS. Print a test boss first.
- **White LED on 3.3 V.** Its forward voltage of 3.0 to 3.4 V leaves almost no headroom, so brightness is unpredictable.
- **Tactile switch current.** Omron states a 1 mA minimum. A GPIO pull-up supplies less.
- **Custom footprints.** Compared with their source drawings only, not with a real part.
- **SHT40 price.** The only price that could be read needs a 2500 piece reel and a company account.

## Smart LEDs and 3.3 V logic

The SK6812MINI sheet asks for 3.4 V at the data input with a 5 V supply. A 3.3 V output does not meet that, so the platform refuses it without a level shifter. This is not true of every part sold as WS2812: the current Worldsemi WS2812B sheet (V5) asks for 2.7 V. Check the sheet of the exact part.

## Prices

- Only prices read on a public supplier page are stored, with basis `listed`, address and date. Pages that need a login or refuse automated access are not used.
- `quantity` is the smallest quantity sold at that price. For packs, the unit price is the pack price divided by the pack size, and `quantity` is the pack size.
- EUR prices include German VAT where the page shows it. Shipping is not included.

## Licensing

- KiCad library names, pad numbers and positions come from the KiCad 9.0.2 libraries (CC BY-SA 4.0 with an exception for designs that use them). `packages/catalog/kicad-pads.json` is an extract of those files.
- Custom footprints and their source licences are listed in `workers/eda/lib/README.md`.
- Datasheets are not redistributed. The catalog stores facts, short quotes and links.

## Adding or changing a part

1. Write `packages/catalog/parts/<id>.json` with status `DRAFT`, evidence and provenance.
2. Pin numbers must equal both the symbol pin numbers and the footprint pad numbers.
3. Refresh the pad extract: `node packages/catalog/src/extract-kicad.ts <kicad share dir> --write`. The directory must hold the KiCad 9.0.2 `symbols` and `footprints` folders.
4. Run `node --test packages/catalog/test/*.test.ts` and `npm run typecheck`.

Geometry is in millimetres in the footprint frame, x right and y down. For a USB connector, `edgeConnector` x and y mark the centre of the mouth, `w` its width, `h` its height, and `zCenter` the height of its centre above the main board.
