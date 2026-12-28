# @matterwright/emulator

Runs the firmware file (UF2) of a design on an emulated RP2040, with the parts
of the design wired to it: buttons, knobs, lights, a buzzer, an SSD1306 display,
SHT4x climate sensors, a BH1750 light sensor and a USB computer. The same code runs in Node, where
`verify.firmware` uses it, and in the browser, where the studio uses it. The
main entry imports nothing from Node.

```ts
import { createDevice } from "@matterwright/emulator";

const device = createDevice({ uf2, firmware: design.firmware });
device.on("hid", (e) => console.log(e.type, e.keys));      // "consumer" ["volume_up"], then []
device.on("display", (e) => draw(e.framebuffer, e.width)); // after every change
device.start();                                            // real time, in slices
device.press("SW1");
```

## API

| Call | What it does |
| --- | --- |
| `createDevice({ uf2, firmware, edgesPerDetent? })` | Powers the device on. Time stands still until `start` or `step`. Throws when the file is not RP2040 firmware. |
| `start({ sliceMs? })`, `stop()`, `running` | Runs in real time, at most `sliceMs` (5) of work at once with a pause between. After a hidden tab it carries on from now and does not catch up. |
| `step(ms)`, `runUntil(done, limitMs)` | Runs emulated time as fast as possible. |
| `press(ref, { bounceMs? })`, `release(ref, …)` | A button, or the push switch of a knob by the knob's reference (`ENC1`). |
| `turn(ref, detents, { edgeMs?, bounceMs? })` | Positive is clockwise. Returns the duration in emulated ms. Turns queue up. |
| `setClimate(tempC, rh, ref?)` | What the sensors measure from now on. |
| `setLight(lux, ref?)`, `setLightCounts(counts, ref?)` | How bright the room is, or the exact number the light sensor answers with. |
| `setSensorFrame(bytes)`, `setSensorNoise(on)` | Exact sensor bytes, or wrong checksums. |
| `connect(ref, on)`, `setI2cFault("hang" \| "none")`, `setPin(gpio, 0 \| 1 \| null)` | Faults and wires. |
| `framebuffer()`, `display` | One byte (0 or 1) per pixel, row by row. Controller state such as contrast. |
| `pins()` | Function, direction, pull, level, PWM duty and role of all 30 GPIOs, read from the chip. |
| `on(event, listener)` | Returns a function that removes the listener. Events: `hid`, `display`, `log`, `led`, `buzzer`, `usb`, `i2c`, `serial`, `state`. |
| `time`, `state`, `speed`, `usb`, `usbError`, `diagnostics`, `reset()` | `speed` is emulated time divided by the time it took. |

`firmware` says what is wired to which pin. What the chip does comes only from
the UF2. `verify.firmware` passes pins it read from the nets instead.

`edgesPerDetent` is a property of the physical knob (`4 * pulsesPerTurn / detents`
from its catalog entry). Without it the emulated knob takes the value the
firmware logs at start, which is fine for playing and wrong for checking.

## Speed

{{SPEED}}

An idle chip sleeps between 1 ms ticks and the emulator jumps over the sleep.
In `start()` a slice takes at most about 5 ms, so a frame at 60 fps keeps room for
rendering. A Web Worker is not required. The package has not been measured in
every browser.

## What it models, and what it does not

- The Cortex-M0+ core, clocks, timers, GPIO, PWM, I2C, watchdog and USB
  registers come from [rp2040js](https://github.com/wokwi/rp2040js) 1.4.4 (MIT).
  `src/i2c.ts` works around its missing I2C interrupt mask.
- USB: a small host enumerates the device, reads its descriptors, opens the
  serial port and polls the HID endpoint. Whole transfers only: no signalling,
  data toggles, polling intervals, hubs or operating system drivers.
- Display and sensors follow the datasheet protocol. Contrast is reported, light is not.
- The buzzer is reported as a frequency and a duty cycle. Sound is not modelled.
- Not modelled: voltage, current, noise, brown-out, wiring length, temperature,
  flash wear, analog inputs, the second core's timing. The chip's unique ID reads as zeros.

A pass here says that the program does the right thing on a chip that behaves
as documented. It is not a test of hardware.

## Boot ROM

The chip's own boot ROM is not included. Parts of it (floating point routines)
are licensed for use on RP2040 devices only, or under GPLv2. `rom/` holds a replacement
written from the documented interface, MIT like this package. It checks the
second stage's checksum, starts it, and offers the memory and bit
functions the pico-sdk looks up. Flash commands are accepted and do nothing. It
has no floating point and no USB drive: when the firmware asks for the bootloader, `state` becomes `"bootloader"`.
Rebuild `src/bootrom.ts` with `rom/build.sh`.

## Tests

`npm test` at the repository root. `test/fixtures/full-pico.uf2` is real
firmware for a synthetic design, built by `test/fixtures/make.sh` in the
firmware worker. Run that script again after changing the C runtime.
