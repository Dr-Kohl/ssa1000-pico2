# SSA1000 Pico 2 tensile tester

Open the [public control panel](https://dr-kohl.github.io/ssa1000-pico2/) in desktop Chrome or Edge on the computer connected to the Pico by USB. Select **Connect Pico** and choose the Pico's serial port. The panel supports velocity control and live HX711 raw-count tracing.

## Current firmware

- Firmware: v0.5.0. HX711 sampling runs on the Pico 2's second core so sensor readings continue while the motor runs.
- Motor: StepperOnline 17HS15-1504S-X1 driven by a DRV8825.
- The configured speed ceiling is 1,200 RPM. This is a command limit to test, not a validated safe speed under load.
- [Firmware source](firmware/)
- [Download the motor-enabled UF2](https://raw.githubusercontent.com/Dr-Kohl/ssa1000-pico2/main/firmware/ssa1000_stepper_motor.uf2)

To flash over USB without BOOTSEL, connect the Pico and run from the firmware directory:

```powershell
.\build.ps1 -Stepper -MotorOutputs -Flash
```

Keep motor power off while flashing. To compile without flashing, omit `-Flash`. The RPM display assumes a 1.8-degree motor and quarter-step mode (800 STEP pulses per motor revolution). The HX711 display is raw counts from Channel A at gain 128; it is not calibrated force.

## Wiring

| Device | Signal | Pico GPIO | Physical pin |
|---|---|---:|---:|
| DRV8825 | STEP | GP2 | 4 |
| DRV8825 | DIR | GP3 | 5 |
| DRV8825 | ENABLE, active low | GP4 | 6 |
| HX711 | DT | GP6 | 9 |
| HX711 | SCK | GP7 | 10 |
| HX711 | VCC | 3V3(OUT) | 36 |
| HX711 | GND | GND | 8 |

Share ground between the Pico and driver. For the current two-gauge half bridge, use two closely matched completion resistors with resistance near the gauges' nominal resistance. Remove power before changing bridge wiring. A railed HX711 reading indicates an invalid or out-of-range input; it is not a force value.

## Strain-gauge calibration and recording

See [Strain-gauge test and calibration notes](docs/strain-gauge-test-and-calibration.md) for the bridge observations, sample-gap fix, and a step-by-step force calibration procedure. The guidance uses a calibrated, tension-rated reference gauge in the actual load path. Do not treat raw HX711 counts as pounds or infer load capacity before calibration.

For local captures, run `python tools/ssa1000_telemetry.py` from the repository root and open the locally served panel at `http://127.0.0.1:8765/`. Captures are written as timestamped JSONL files under `tools/` and are intentionally excluded from Git; keep calibration data backed up separately.

## Motor reference

- [StepperOnline 17HS15-1504S-X1 product page](https://www.omc-stepperonline.com/nema-17-bipolar-1-8deg-40ncm-56-4oz-in-1-5a-42x42x38mm-4-wires-17hs15-1504s-x1)
- [Motor torque/speed curve](https://www.omc-stepperonline.com/download/17HS15-1504S-X1.pdf)
- [DRV8825 datasheet](https://www.ti.com/product/DRV8825)
