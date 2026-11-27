cmake_minimum_required(VERSION 3.17)

set(PICO_BOARD pico2 CACHE STRING "Target board")
include($ENV{PICO_SDK_PATH}/external/pico_sdk_import.cmake)
project(ssa1000_blink C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
pico_sdk_init()

add_executable(ssa1000_blink src/main.c)
target_link_libraries(ssa1000_blink pico_stdlib)
target_compile_definitions(ssa1000_blink PRIVATE
    PICO_STDIO_USB_ENABLE_RESET_VIA_VENDOR_INTERFACE=1)
pico_enable_stdio_uart(ssa1000_blink 0)
pico_enable_stdio_usb(ssa1000_blink 1)
pico_set_program_name(ssa1000_blink "SSA1000 Blink")
pico_set_program_version(ssa1000_blink "0.1.0")
pico_add_extra_outputs(ssa1000_blink)

option(SSA1000_MOTOR_OUTPUTS "Enable DRV8825 outputs on GP2, GP3, and GP4" OFF)
add_executable(ssa1000_stepper src/stepper.c src/hx711.c)
target_link_libraries(ssa1000_stepper PRIVATE pico_stdlib pico_multicore)
target_compile_definitions(ssa1000_stepper PRIVATE
    MOTOR_OUTPUTS=$<BOOL:${SSA1000_MOTOR_OUTPUTS}>
    PICO_STDIO_USB_ENABLE_RESET_VIA_VENDOR_INTERFACE=1
    PICO_STDIO_USB_STDOUT_TIMEOUT_US=2000)
pico_enable_stdio_uart(ssa1000_stepper 0)
pico_enable_stdio_usb(ssa1000_stepper 1)
pico_set_program_name(ssa1000_stepper "SSA1000 Stepper")
pico_set_program_version(ssa1000_stepper "0.5.0")
pico_add_extra_outputs(ssa1000_stepper)
