# Emulator fixtures

- `full-pico.*`: synthetic design with every kind of part, built by `make.sh`.
- `keyboard-pico.*`: firmware of the 44-key keyboard with a knob, copied from a local stack that built the sentence "A compact keyboard with a knob" on 2026-12-27. `firmware.json` is the `firmware` part of that design. To renew it, build the same sentence and copy `firmware.uf2` from the package.
