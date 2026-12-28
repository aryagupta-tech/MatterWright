# MatterWright KiCad library

Footprints and symbols for parts that the KiCad 9.0.2 libraries do not cover. The catalog refers to them as `matterwright:Name` with `kicad.custom` set to true.

Conventions: origin at pad 1 for displays and the light sensor and at the module centre for the XIAO, x right, y down, seen from the top of the main board. All pads are through-hole for 2.54 mm headers: 1.7 mm pad, 1.0 mm drill.

| Item | Source of the geometry | Source licence |
| --- | --- | --- |
| `Seeed_XIAO_RP2040_THT` | Pads and outline of Seeed's `XIAO-RP2040-DIP.kicad_mod` from [OSHW-XIAO-Series](https://github.com/Seeed-Studio/OSHW-XIAO-Series), sha256 `b34d7c42…ef7fb5`. Rotated with (x, y) to (y, -x) so USB faces up. Drill enlarged from 0.889 to 1.0 mm. USB overhang from Seeed's STEP model. | MIT. Seeed also publishes the file in OPL_Kicad_Library under CC BY-SA 4.0 |
| `OLED_Adafruit_326_0.96in` | [Adafruit board file](https://github.com/adafruit/Adafruit-128x64-Monochrome-OLED-PCB) at commit `51ef8e24`, mirrored to the display side | CC BY-SA 3.0 |
| `OLED_Adafruit_938_1.3in` | [Adafruit board file](https://github.com/adafruit/Adafruit-1.3inch-128x64-Mono-OLED-PCB) at commit `02c953af`, mirrored to the display side | CC BY-SA 3.0 |
| `Adafruit_BH1750_4681` | [Adafruit board file](https://github.com/adafruit/Adafruit-BH1750-PCB) at commit `0b61eb2c`, seen from the sensor side | CC BY-SA 3.0 |
| `OLED_DFRobot_DFR0650_0.96in` | [DFRobot dimension drawing and DXF](https://wiki.dfrobot.com/dfr0650/) V1.0 | No licence stated. Dimensions only, drawing not copied |
| `OLED_HS96L03W2C03_0.96in` | Outline drawing in the HS datasheet (LCSC C5248080). Held for review, see the catalog entry | Dimensions only, drawing not copied |
| Symbols | Pin names and numbers from the same sources, drawn for this project | |

The Adafruit display and light sensor footprints reuse dimensions from CC BY-SA 3.0 designs. Treat them as CC BY-SA 3.0 and keep this credit to Adafruit Industries.

Mounting holes of these modules are drawn on `F.Fab` only. They are not drilled in the main board.

None of these footprints has been checked against a physical part or a manufactured board.

After changing a file here, run `node packages/catalog/src/extract-kicad.ts <kicad share dir> --write` and the catalog tests.
