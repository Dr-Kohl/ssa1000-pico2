param([switch]$Flash, [switch]$Stepper, [switch]$MotorOutputs)
$ErrorActionPreference = 'Stop'

# Reuse the Arduino-Pico SDK and tools already installed on this computer.
$packageRoot = Join-Path $env:LOCALAPPDATA 'Arduino15/packages/rp2040'
if (-not $env:PICO_SDK_PATH) {
    $env:PICO_SDK_PATH = Join-Path $packageRoot 'hardware/rp2040/5.6.0/pico-sdk'
}
$compilerDirectory = Join-Path $packageRoot 'tools/pqt-gcc/4.1.0-1aec55e/bin'
$picotool = Join-Path $packageRoot 'tools/pqt-picotool/4.1.0-1aec55e/picotool.exe'
$buildDirectory = Join-Path $PSScriptRoot 'build'
if ($MotorOutputs -and -not $Stepper) { throw 'MotorOutputs requires Stepper.' }
$target = if ($Stepper) { 'ssa1000_stepper' } else { 'ssa1000_blink' }
$outputs = if ($MotorOutputs) { 'ON' } else { 'OFF' }
$elfFile = Join-Path $buildDirectory "$target.elf"
$uf2Name = if ($MotorOutputs) { 'ssa1000_stepper_motor.uf2' } else { "$target.uf2" }
$uf2File = Join-Path $buildDirectory $uf2Name

foreach ($required in @($env:PICO_SDK_PATH, $compilerDirectory, $picotool)) {
    if (-not (Test-Path -LiteralPath $required)) { throw "Missing tool: $required" }
}

& cmake -S $PSScriptRoot -B $buildDirectory -G Ninja '-DPICO_BOARD=pico2' '-DPICO_NO_PICOTOOL=1' "-DPICO_TOOLCHAIN_PATH=$compilerDirectory" '-DCMAKE_BUILD_TYPE=Release' "-DSSA1000_MOTOR_OUTPUTS=$outputs"
if ($LASTEXITCODE -ne 0) { throw 'CMake configuration failed.' }
& cmake --build $buildDirectory --target $target --parallel 8
if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }

# The bundled picotool is older than the SDK's automatic discovery requires.
# Use its supported ELF-to-UF2 converter explicitly for RP2350 ARM secure.
& $picotool uf2 convert $elfFile $uf2File --family rp2350-arm-s
if ($LASTEXITCODE -ne 0) { throw 'UF2 conversion failed.' }

if ($Flash) {
    & $picotool info
    if ($LASTEXITCODE -eq -7) {
        # The application USB reset interface can enter BOOTSEL on request.
        & $picotool reboot -f -u
        if ($LASTEXITCODE -ne 0) {
            throw 'No Pico in BOOTSEL and no compatible running Pico responded to the USB reset.'
        }
        $bootloaderReady = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            Start-Sleep -Milliseconds 250
            & $picotool info | Out-Null
            if ($LASTEXITCODE -eq 0) {
                $bootloaderReady = $true
                break
            }
        }
        if (-not $bootloaderReady) { throw 'Pico USB reset succeeded, but BOOTSEL did not enumerate.' }
    } elseif ($LASTEXITCODE -ne 0) {
        throw 'Could not identify a unique Pico in BOOTSEL mode.'
    }
    & $picotool load -v $uf2File
    if ($LASTEXITCODE -ne 0) { throw 'Flash or verification failed.' }
    & $picotool info -a
    if ($LASTEXITCODE -ne 0) { throw 'Could not read back firmware information.' }
    & $picotool reboot
    if ($LASTEXITCODE -ne 0) { throw 'Reboot failed.' }
}
Write-Output "Firmware ready: $uf2File"
