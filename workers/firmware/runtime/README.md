# Firmware for your device

This is the complete source of the firmware MatterWright built for this design.
`config.h` and `config.c` hold everything that is specific to it. The code in
`src/` is the same for every device.

## Load it

1. Hold the boot button on the controller board ({{BOOT}}) and plug in the USB cable.
2. A drive named `RPI-RP2` appears. Copy `firmware.uf2` onto it.
3. The device restarts and works. The drive disappears by itself.

Once this firmware runs, you do not need the boot button again. Open and close
the device's serial port at 1200 baud and the drive appears:

    stty -F /dev/ttyACM0 1200          # Linux
    stty -f /dev/cu.usbmodemXXXX 1200  # macOS

## Pins ({{BOARD}})

{{PINS}}

Buttons connect a pin to ground and use the chip's pull-ups. Lights are driven
high through a resistor to ground.

## Build it yourself

You need CMake, Ninja, `arm-none-eabi-gcc` and the
[pico-sdk](https://github.com/raspberrypi/pico-sdk) {{SDK}} with its `tinyusb` submodule.

    export PICO_SDK_PATH=/path/to/pico-sdk
    cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
    ninja -C build

The result is `build/firmware.uf2`. With the same compiler and SDK it matches
the supplied file byte for byte.

## Watch it work

The device also shows up as a serial port that prints one line per event, for
example `t=5120 ev=press ref=SW1 act=media:mute`.

## Before you sell it

The USB identifiers (1209:0001 and 1209:0002) are reserved by pid.codes for
private testing. Get your own pair and change them in `src/usb.c`.

## Licences

The code is under the MIT licence, see `LICENSE`. The display fonts are Adobe
Helvetica bitmaps, their notice is at the top of `src/assets.c`. The pico-sdk is
under BSD-3-Clause and TinyUSB under the MIT licence.
