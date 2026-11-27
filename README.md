# SSA1000 Pico 2 control panel

Open the [live control panel](https://dr-kohl.github.io/ssa1000-pico2/) in desktop Chrome or Edge on the computer with the Pico plugged in by USB. Select **Connect Pico** and choose the Pico's serial port.

## Pico 2 firmware

- [Firmware source](firmware/)
- [Download the motor-enabled UF2](https://raw.githubusercontent.com/Dr-Kohl/ssa1000-pico2/main/firmware/ssa1000_stepper_motor.uf2)

If the Pico already has the SSA1000 firmware, you can use it on another computer without reflashing. To install the UF2 on a Pico 2, switch off the motor supply, hold **BOOTSEL** while plugging in USB, then copy the UF2 to the drive that appears. The board reboots automatically.

To build from source on Windows, install CMake, Ninja, and the Arduino-Pico SDK and tools expected by [build.ps1](firmware/build.ps1). From the firmware folder, run:

```powershell
.\build.ps1 -Stepper -MotorOutputs
```

Add `-Flash` to program over USB. Leave motor power off while flashing.

| Device | Signal | Pico GPIO | Physical pin |
|---|---|---|---:|
| DRV8825 | STEP | GP2 | 4 |
| DRV8825 | DIR | GP3 | 5 |
| DRV8825 | ENABLE, active low | GP4 | 6 |
| HX711 | DT | GP6 | 9 |
| HX711 | SCK | GP7 | 10 |
| HX711 | VCC | 3V3(OUT) | 36 |
| HX711 | GND | GND | 8 |

Share ground between the Pico and driver. The control panel's RPM display assumes a 1.8-degree motor and quarter-step mode. The HX711 displays raw counts on channel A at gain 128.
