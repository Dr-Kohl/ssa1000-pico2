# Strain-gauge test and calibration notes

## Current setup

- Controller: Raspberry Pi Pico 2.
- Motor: StepperOnline 17HS15-1504S-X1, driven by a DRV8825.
- Motor firmware: v0.5.0, with the HX711 sampler running on the second Pico core.
- Step mode: quarter-step, or 800 STEP pulses per motor revolution for a 1.8-degree motor.
- Speed command limit: 1,200 RPM. Treat this as a configured ceiling, not a proven safe or achievable load speed. Actual speed and torque depend on supply voltage, current limit, mechanics, and load.
- Bridge: two nominal 120-ohm gauges with two completion resistors, one gauge/resistor in each bridge leg. HX711 Channel A, gain 128.

The manufacturer's published motor curve uses a different driver and test conditions from this machine. It does not establish the usable speed or force capacity of the assembled tester.

## Bridge wiring observations

The first arrangement put the two gauges in adjacent bridge arms and produced a responsive signal. Swapping one gauge with its completion resistor (the alternate arrangement) railed the HX711, so that was not a valid comparison under the wiring as tested. The rail result is a wiring/bridge balance warning, not evidence about which mechanical gauge arrangement is more sensitive.

Before changing bridge wiring, remove power. Check that excitation connects to E+ and E−, and that A+ and A− are the two bridge midpoints. Confirm there are no accidental shorts or loose leads. Closely matched completion resistors help balance the bridge. A few millivolts of differential offset can occur with imperfect matching and is amplified heavily by the HX711.

The displayed raw counts are not force units. Do not infer pounds from the current plots, and do not use them to claim the tester's load capacity.

## Sampling and the data gap fix

An earlier capture showed stale HX711 values while motor commands were active: 75 of 81 observed UI states were not fresh. Firmware v0.5.0 moved HX711 sampling to the Pico 2's second core to keep sampling independent of the step pulse schedule.

The follow-up local capture contained 344 samples over about 42.5 seconds, with a median sample interval near 125 ms, a longest interval near 139 ms, and no null samples or gaps over 250 ms. The observed interval is consistent with roughly 8 samples/second. This is evidence that the logging gap improved in that run; it is not a calibrated force measurement or proof of all operating conditions.

## Calibrating force

Use a traceable or otherwise calibrated, tension-rated force gauge or load cell in series with the machine's actual load path. The machine pulls downward, so the reference instrument must be installed in the same tension direction and its attachments and reaction structure must be rated for the expected force.

1. Secure the frame, fixtures, and reference gauge so nothing can slip or fall. Keep people clear of the loaded line and pinch/crush zones.
2. Start with no load and record the bridge's raw baseline.
3. Apply several measured loads across the range you expect to use, increasing gradually. At each point, record the reference force and the HX711 raw value after it settles.
4. Unload in steps and repeat points to check hysteresis and repeatability. Repeat the sequence to see whether the zero returns.
5. Fit a conversion from raw counts to force only after collecting those paired measurements. Keep the raw data, calibration points, units, direction, and setup details together.
6. Verify the conversion with intermediate loads that were not used to fit it.

A luggage or fish scale may be useful only if it is explicitly rated for the load and loading direction, and its mounting is secure. Do not suspend a high load from an unrated 2-by-4, hook, or household scale. A reference instrument's maximum rating is not a safe working load for improvised supports. If the expected test force may exceed the safe rating of the frame or fixtures, stop and upgrade the structure before testing.

## Recording data locally

The browser panel can send a local telemetry recording to the helper at `http://127.0.0.1:8766`. Start the helper from the repository root:

```powershell
python tools/ssa1000_telemetry.py
```

Serve the local website on the same computer as the Pico:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Open `http://127.0.0.1:8765/`, connect to the Pico, and use the recording controls. The helper stores timestamped JSONL captures under `tools/`; these raw test logs are local data and should not be committed to the public repository. Keep a separate copy of any capture used for calibration.

## Reference links

- [StepperOnline 17HS15-1504S-X1](https://www.omc-stepperonline.com/nema-17-bipolar-1-8deg-40ncm-56-4oz-in-1-5a-42x42x38mm-4-wires-17hs15-1504s-x1)
- [StepperOnline motor torque/speed curve](https://www.omc-stepperonline.com/download/17HS15-1504S-X1.pdf)
- [Texas Instruments DRV8825 product page and datasheet](https://www.ti.com/product/DRV8825)
- [NIST: Calibration of force-measuring instruments](https://www.nist.gov/pml/weights-and-measures/calibration-services)
