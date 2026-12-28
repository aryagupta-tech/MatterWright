cmake_minimum_required(VERSION 3.20)

if(NOT DEFINED PICO_BOARD)
  file(READ "${CMAKE_CURRENT_LIST_DIR}/board.txt" PICO_BOARD)
  string(STRIP "${PICO_BOARD}" PICO_BOARD)
endif()
set(PICO_BOARD "${PICO_BOARD}" CACHE STRING "Pico SDK board name")
include(pico_sdk_import.cmake)

project(firmware C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
pico_sdk_init()

# No local paths in the output: any checkout gives the same bytes.
add_compile_options("-ffile-prefix-map=${CMAKE_CURRENT_LIST_DIR}=/firmware" "-ffile-prefix-map=${PICO_SDK_PATH}=/pico-sdk")

add_executable(firmware
  config.c
  src/main.c src/input.c src/i2c_bus.c src/ssd1306.c src/sht4x.c
  src/leds.c src/usb.c src/log.c src/ui.c src/gfx.c src/assets.c)
target_include_directories(firmware PRIVATE ${CMAKE_CURRENT_LIST_DIR} src)
target_compile_options(firmware PRIVATE $<$<COMPILE_LANGUAGE:C>:-Wall -Wextra -Wconversion -Wno-sign-conversion>)
set_source_files_properties(config.c src/main.c src/input.c src/i2c_bus.c src/ssd1306.c src/sht4x.c src/leds.c src/log.c src/ui.c src/gfx.c src/assets.c
  PROPERTIES COMPILE_OPTIONS "-Werror")
# Drivers that few devices need. Linking them only on demand keeps every other image byte for byte the same.
foreach(driver "LIGHT:src/bh1750.c" "BUZZER:src/buzzer.c")
  string(REPLACE ":" ";" driver "${driver}")
  list(GET driver 0 name)
  list(GET driver 1 source)
  file(STRINGS "${CMAKE_CURRENT_LIST_DIR}/config.h" used REGEX "^#define MW_${name}_COUNT 1$")
  if(used)
    target_sources(firmware PRIVATE ${source})
    set_source_files_properties(${source} PROPERTIES COMPILE_OPTIONS "-Werror")
  endif()
endforeach()

pico_set_program_name(firmware "MatterWright device")
pico_set_program_version(firmware "1")
target_compile_definitions(firmware PRIVATE
  PICO_NO_BI_PROGRAM_BUILD_DATE=1     # the same input gives the same bytes
  PICO_PRINTF_SUPPORT_FLOAT=0
  PICO_PRINTF_SUPPORT_EXPONENTIAL=0)
# All arithmetic is in integers.
pico_set_float_implementation(firmware none)
pico_set_double_implementation(firmware none)
pico_enable_stdio_uart(firmware 0)    # no GPIO is used for logging
pico_enable_stdio_usb(firmware 0)

target_link_libraries(firmware pico_stdlib pico_unique_id hardware_i2c hardware_pwm hardware_watchdog tinyusb_device)
pico_add_extra_outputs(firmware)
