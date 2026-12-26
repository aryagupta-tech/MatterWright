# syntax=docker/dockerfile:1
# Firmware engine: compiles RP2040 firmware from the Hardware IR and runs the
# compiled image in an emulator. Build context is the repository root:
#   scripts/heavy.sh docker build -f workers/firmware/Dockerfile -t matterwright/firmware .

ARG DEBIAN=debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ARG NODE=node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6

FROM ${NODE} AS node

# --- cross toolchain, only the Cortex-M0+ variants ---------------------------
FROM ${DEBIAN} AS toolchain
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      cmake ninja-build python3 \
      gcc-arm-none-eabi libnewlib-arm-none-eabi libstdc++-arm-none-eabi-newlib \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man /usr/share/info /usr/share/locale \
 # The RP2040 needs one multilib (thumb/v6-m/nofp). The others are 1 GB of dead weight.
 && find /usr/lib/arm-none-eabi /usr/lib/gcc/arm-none-eabi -type d -path '*/thumb/*' -name 'v[78]*' -prune -exec rm -rf {} + \
 && find /usr/lib/arm-none-eabi /usr/lib/gcc/arm-none-eabi -type d -path '*/arm/*' -name 'v*' -prune -exec rm -rf {} + \
 && find /usr/lib/arm-none-eabi -name '*.a' \( -name '*_p.a' -o -name '*_g.a' \) -delete \
 && printf 'int main(void){return 0;}' > /tmp/t.c \
 && arm-none-eabi-gcc -mcpu=cortex-m0plus -mthumb --specs=nosys.specs /tmp/t.c -o /tmp/t.elf && rm /tmp/t.*

# --- pico-sdk, TinyUSB and picotool, each pinned to a commit ------------------
FROM toolchain AS sdk
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates g++ && rm -rf /var/lib/apt/lists/*
ARG PICO_SDK_COMMIT=079c6f39023649b154152db30f1d781e884879bc
ARG TINYUSB_COMMIT=86ad6e56c1700e85f1c5678607a762cfe3aa2f47
ARG PICOTOOL_COMMIT=2041936441b48a3cc53ae3da9e805229fe8f4e18
RUN set -eux; \
    fetch() { git init -q "$2"; git -C "$2" fetch -q --depth 1 "$1" "$3"; git -C "$2" checkout -q FETCH_HEAD; test "$(git -C "$2" rev-parse HEAD)" = "$3"; }; \
    fetch https://github.com/raspberrypi/pico-sdk /opt/pico-sdk "$PICO_SDK_COMMIT"; \
    test "$(git -C /opt/pico-sdk ls-tree HEAD lib/tinyusb | cut -f1 | cut -d' ' -f3)" = "$TINYUSB_COMMIT"; \
    rmdir /opt/pico-sdk/lib/tinyusb; \
    fetch https://github.com/hathach/tinyusb /opt/pico-sdk/lib/tinyusb "$TINYUSB_COMMIT"; \
    fetch https://github.com/raspberrypi/picotool /src/picotool "$PICOTOOL_COMMIT"; \
    cmake -S /src/picotool -B /src/picotool/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DPICO_SDK_PATH=/opt/pico-sdk \
      -DPICOTOOL_NO_LIBUSB=1 -DPICOTOOL_FLAT_INSTALL=1 -DCMAKE_INSTALL_PREFIX=/opt -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc"; \
    ninja -C /src/picotool/build -j3 install; \
    strip /opt/picotool/picotool; \
    rm -rf /opt/pico-sdk/.git /opt/pico-sdk/lib/tinyusb/.git /opt/pico-sdk/lib/tinyusb/examples /opt/pico-sdk/lib/tinyusb/docs /opt/pico-sdk/lib/tinyusb/test /opt/pico-sdk/test; \
    echo "$PICO_SDK_COMMIT" > /opt/pico-sdk/COMMIT; echo "$TINYUSB_COMMIT" > /opt/pico-sdk/lib/tinyusb/COMMIT

# --- the emulator's one dependency --------------------------------------------
FROM ${DEBIAN} AS emulator
ADD --checksum=sha256:da6786cb2e84a9e8006d611d048f77dc0212b40807e62b5b2f2a861aa2f64b3f \
    https://registry.npmjs.org/rp2040js/-/rp2040js-1.4.4.tgz /tmp/rp2040js.tgz
RUN mkdir -p /out/rp2040js && tar -xzf /tmp/rp2040js.tgz -C /out/rp2040js --strip-components=1 --no-same-owner \
 && find /out/rp2040js \( -name '*.map' -o -name '*.d.ts' \) -delete

# --- the worker ----------------------------------------------------------------
FROM toolchain
RUN useradd --uid 10001 --no-create-home --home-dir /tmp --shell /usr/sbin/nologin mw && install -d -o 10001 -g 10001 /spool
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=sdk /opt/pico-sdk /opt/pico-sdk
COPY --from=sdk /opt/picotool /opt/picotool
COPY --from=emulator /out/rp2040js /app/node_modules/rp2040js
COPY workers/common/runner.py workers/common/mw_engine.py /app/
COPY workers/firmware/mw_fw /app/mw_fw
COPY workers/firmware/runtime /app/workers/firmware/runtime
COPY workers/firmware/tools/fonts /app/workers/firmware/tools/fonts
COPY workers/firmware/verify /app/workers/firmware/verify
COPY packages/emulator /app/packages/emulator
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    MW_TOOLCHAIN="gcc-arm-none-eabi 14.2, pico-sdk 2.3.1, tinyusb 86ad6e56, picotool 2.3.1, rp2040js 1.4.4, node 24"
RUN node -v && python3 -c "import mw_fw.handler" && node --input-type=module -e "await import('/app/workers/firmware/verify/checks.ts')"
USER 10001:10001
WORKDIR /tmp
VOLUME /spool
CMD ["python3", "/app/runner.py", "mw_fw.handler"]
