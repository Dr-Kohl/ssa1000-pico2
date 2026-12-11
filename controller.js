(() => {
  const root = document.getElementById('ssa-dials');
  const find = selector => root.querySelector(selector);
  const stop = find('[data-stop]');
  const connect = find('[data-connect]');
  const connection = find('[data-connection]');
  const status = find('[data-state]');
  const record = find('[data-record]');
  const recordStatus = find('[data-record-status]');
  const rpm = find('#ssa-rpm');
  const applyRpm = find('[data-apply-rpm]');
  const jogButtons = [...root.querySelectorAll('[data-jog]')];
  const strainZero = find('[data-strain-zero]');
  const strainReset = find('[data-strain-reset]');
  const forceFactor = find('#ssa-force-factor');
  const forceFactorStatus = find('#ssa-force-factor-status');
  const forceReading = find('#ssa-force');
  const forceStatus = find('[data-force-status]');
  const strainChart = find('[data-strain-chart]');
  const forceFormat = new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const forceFactorStorageKey = 'ssa1000-counts-per-lbf';
  let countsPerPound = forceFactor.valueAsNumber;
  try {
    const savedFactor = Number(localStorage.getItem(forceFactorStorageKey));
    if (Number.isFinite(savedFactor) && savedFactor >= Number(forceFactor.min)) {
      countsPerPound = savedFactor;
      forceFactor.value = String(savedFactor);
    }
  } catch {
    // Calibration is still editable if browser storage is unavailable.
  }
  const travelFactor = find('#ssa-travel-factor');
  const travelStatus = find('#ssa-travel-status');
  const stepCount = find('#ssa-step-count');
  const travelReading = find('#ssa-travel');
  const travelZero = find('[data-travel-zero]');
  const travelTrace = find('[data-travel-path]');
  const travelForceAxis = find('[data-travel-force-axis]');
  const travelPositionAxis = find('[data-travel-position-axis]');
  const travelForceHigh = find('[data-travel-force-high]');
  const travelForceLow = find('[data-travel-force-low]');
  const travelLeft = find('[data-travel-left]');
  const travelRight = find('[data-travel-right]');
  const travelFactorStorageKey = 'ssa1000-counts-per-mm';
  const travelFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
  const travelPointLimit = 4096;
  let travelOrigin = null;
  let travelPoints = [];
  let travelGap = false;
  try {
    travelFactor.value = localStorage.getItem(travelFactorStorageKey) ?? '';
  } catch {
    // Travel calibration can still be entered for this session.
  }
  const strainTrace = find('[data-strain-path]');
  const strainBaseline = find('[data-strain-baseline]');
  const strainWindow = 30000;
  let strainPoints = [];
  let strainOffset = null;
  // StepperOnline 1.8° motor with the driver physically set to ¼ microstep.
  const pulsesPerTurn = 800;
  const maxSupportedRpm = 1200;
  const maxSupportedRate = Math.round(maxSupportedRpm * pulsesPerTurn / 60);
  const encoder = new TextEncoder();
  const messages = {
    ready: 'Ready', moving: 'Moving', complete: 'Move complete',
    stopped: 'Stopped', zeroed: 'Position set to zero', link_lost: 'Stopped after USB link loss',
    limit: 'Position counter limit reached',
  };
  let session = null;
  let opening = false;
  let recording = false;

  function render(state) {
    const speed = state?.speed ?? 0;
    const maxRate = state?.maxRate ?? 200;
    rpm.max = (maxRate * 60 / pulsesPerTurn).toFixed(1);
    show(find('[data-speed]'), state ? (speed * 60 / pulsesPerTurn).toFixed(1) : '—');
    const canJog = typeof state?.jog === 'boolean';
    for (const field of [rpm, ...jogButtons]) field.disabled = !canJog;
    applyRpm.disabled = !state?.jog;
    stop.disabled = !state;
    const raw = state?.hx711;
    const hasReading = Number.isInteger(raw) && raw >= -8388608 && raw <= 8388607;
    show(find('#ssa-hx711-raw'), hasReading ? raw.toLocaleString() : '—');
    show(find('[data-hx711-status]'),
      hasReading ? (raw === -8388608 || raw === 8388607 ? 'At input limit' : 'Channel A · gain 128') :
      !state ? 'Connect the Pico to read the sensor' :
      raw === null ? 'Waiting for HX711' : 'HX711 needs updated Pico firmware');
    if (state) {
      show(status, state.jog ? (state.direction < 0 ? 'Running in reverse' : 'Running forward') :
          messages[state.result]);
      show(connection, state.outputs ? 'Connected · Motor outputs enabled' : 'Connected · USB test mode');
    }
  }

  function show(element, message) {
    if (element.textContent !== message) element.textContent = message;
  }

  const validStrain = raw => Number.isInteger(raw) && raw >= -8388608 && raw <= 8388607;

  const usableStrain = raw => validStrain(raw) && raw > -8388608 && raw < 8388607;

  const forceFromRaw = raw => (strainOffset - raw) / countsPerPound;

  function recentStrain() {
    const cutoff = performance.now() - 1000;
    return strainPoints.filter(({ time, raw }) => time >= cutoff && usableStrain(raw));
  }

  function drawStrain(raw, now = performance.now()) {
    strainPoints = strainPoints.filter(point => point.time >= now - strainWindow);
    const tared = strainOffset !== null;

    const format = tared ? value => forceFormat.format(value) + ' lbf' : value => value.toLocaleString();
    show(forceReading, tared && usableStrain(raw) ? format(forceFromRaw(raw)) : '— lbf');
    show(forceStatus, !tared ? 'Tare with the fixture unloaded' : '');
    forceStatus.hidden = tared;
    strainChart.setAttribute('aria-label', tared ? 'Force in pounds over the last 30 seconds' :
      'Strain gauge counts over the last 30 seconds');
    strainZero.disabled = !usableStrain(raw) || recentStrain().length < 3;
    strainReset.disabled = !tared;
    const points = tared ? strainPoints.filter(point => usableStrain(point.raw)) : strainPoints;
    strainBaseline.toggleAttribute('hidden', !tared || !points.length);
    if (!points.length) {
      strainTrace.setAttribute('d', '');
      show(find('[data-strain-high]'), '—');
      show(find('[data-strain-low]'), '—');
      return;
    }
    const values = points.map(point => tared ? forceFromRaw(point.raw) : point.raw);
    const minimum = Math.min(...values, ...(tared ? [0] : []));
    const maximum = Math.max(...values, ...(tared ? [0] : []));
    const pad = tared ? Math.max(0.05, (maximum - minimum) * 0.08) :
      Math.max(1, Math.ceil((maximum - minimum) * 0.08));
    const low = minimum - pad, high = maximum + pad;
    const y = value => (high - value) * 170 / (high - low);
    show(find('[data-strain-high]'), format(high));
    show(find('[data-strain-low]'), format(low));
    strainBaseline.setAttribute('y1', y(0));
    strainBaseline.setAttribute('y2', y(0));
    const path = points.map((point, index) => {
      const separated = index === 0 || point.time - points[index - 1].time > 1000;
      const x = 600 * (1 - (now - point.time) / strainWindow);
      return (separated ? 'M' : 'L') + x.toFixed(1) + ' ' + y(values[index]).toFixed(1);
    }).join(' ');
    strainTrace.setAttribute('d', path);
  }

  function addTravelPoint(state, time) {
    if (travelOrigin === null) return;
    if (!usableStrain(state.hx711)) {
      travelGap = true;
      return;
    }
    const last = travelPoints.at(-1);
    if (last?.position === state.position && last.raw === state.hx711 && !travelGap) return;
    travelPoints.push({
      position: state.position, raw: state.hx711,
      separated: travelGap || !last || time - last.time > 1000, time,
    });
    travelGap = false;
    if (travelPoints.length > travelPointLimit) {
      // Keep the full span of long runs in the preview. The recorder keeps every sample.
      const tail = travelPoints.at(-1);
      travelPoints = travelPoints.filter((point, i, points) =>
        i % 2 === 0 || point.separated || points[i + 1]?.separated);
      if (travelPoints.at(-1) !== tail) travelPoints.push(tail);
    }
  }

  function drawTravel(state) {
    const factor = travelFactor.valueAsNumber;
    const calibrated = travelFactor.validity.valid && Number.isFinite(factor);
    const zeroed = travelOrigin !== null;
    const ready = calibrated && zeroed && strainOffset !== null && travelPoints.length > 1;
    const toTravel = position => (position - travelOrigin) / factor;
    show(stepCount, state ? state.position.toLocaleString() : '—');
    travelZero.disabled = !state;
    show(travelReading, state && zeroed ?
      (calibrated ? travelFormat.format(toTravel(state.position)) + ' mm' :
        (state.position - travelOrigin).toLocaleString() + ' steps') : '—');
    show(travelStatus, !state ? 'Connect the Pico to read the step count.' :
      !zeroed ? 'Click Zero travel at the start position.' :
      !calibrated ? 'Enter at least 0.01 counts/mm to scale the captured trace.' :
      strainOffset === null ? 'Tare force with the fixture unloaded to plot force.' :
      !ready ? 'Waiting for a change in position or force.' : '');
    travelStatus.hidden = ready;
    travelForceAxis.toggleAttribute('hidden', !ready);
    travelPositionAxis.toggleAttribute('hidden', !ready);
    if (!ready) {
      travelTrace.setAttribute('d', '');
      for (const label of [travelForceHigh, travelForceLow, travelLeft, travelRight]) show(label, '—');
      return;
    }

    const positions = travelPoints.map(point => toTravel(point.position));
    const forces = travelPoints.map(point => forceFromRaw(point.raw));
    const left = Math.min(0, ...positions);
    const right = Math.max(0, ...positions);
    const bottom = Math.min(0, ...forces);
    const top = Math.max(0, ...forces);
    const xPad = Math.max(0.001, (right - left) * 0.05);
    const yPad = Math.max(0.05, (top - bottom) * 0.08);
    const x = value => 600 * (value - left + xPad) / (right - left + 2 * xPad);
    const y = value => 220 * (top + yPad - value) / (top - bottom + 2 * yPad);
    show(travelForceHigh, forceFormat.format(top + yPad) + ' lbf');
    show(travelForceLow, forceFormat.format(bottom - yPad) + ' lbf');
    show(travelLeft, travelFormat.format(left - xPad) + ' mm');
    show(travelRight, travelFormat.format(right + xPad) + ' mm');
    travelForceAxis.setAttribute('y1', y(0));
    travelForceAxis.setAttribute('y2', y(0));
    travelPositionAxis.setAttribute('x1', x(0));
    travelPositionAxis.setAttribute('x2', x(0));
    const path = travelPoints.map((point, i) =>
      (point.separated ? 'M' : 'L') + x(positions[i]).toFixed(2) + ' ' + y(forces[i]).toFixed(2)).join(' ');
    travelTrace.setAttribute('d', path);
  }

  function write(link, command) {
    return link.writer.write(encoder.encode(command + '\n'));
  }

  async function close(link, reason, requestStop = false) {
    if (session !== link) return;
    session = null;
    opening = true;
    connect.disabled = true;
    clearInterval(link.poll);
    render(null);
    strainOffset = null;
    strainPoints = [];
    travelOrigin = null;
    travelPoints = [];
    travelGap = false;
    drawStrain(null);
    drawTravel(null);
    show(connection, 'Disconnected');
    show(status, reason);
    try {
      if (requestStop && link.state) {
        // Permit the USB watchdog to take over if a write hangs.
        await Promise.race([
          write(link, 'STOP'),
          new Promise(resolve => setTimeout(resolve, 250)),
        ]);
      }
    } catch {
      // The port may already be gone.
    } finally {
      await Promise.allSettled([link.reader.cancel(), link.writer.abort()]);
      link.reader.releaseLock();
      link.writer.releaseLock();
      try { await link.port.close(); } catch { /* Already disconnected. */ }
      opening = false;
      connect.disabled = false;
      connect.textContent = 'Connect Pico';
    }
  }

  function receive(link, line) {
    let state;
    try { state = JSON.parse(line); } catch { return; }
    if (state?.type === 'error' && link.state) {
      show(status, 'Pico rejected the command');
      return;
    }
    if (state?.type !== 'state' || typeof state.outputs !== 'boolean' ||
        !Number.isSafeInteger(state.position) || !Number.isInteger(state.speed) ||
        (state.maxRate !== undefined && (!Number.isInteger(state.maxRate) || state.maxRate < 1 || state.maxRate > maxSupportedRate)) ||
        (state.jog !== undefined && typeof state.jog !== 'boolean') ||
        (state.jog && state.direction !== -1 && state.direction !== 1) ||
        state.speed < 0 || state.speed > (state.maxRate ?? 200) || !Number.isInteger(state.remaining) ||
        state.remaining < 0 || state.remaining > 2000 || !Object.hasOwn(messages, state.result)) return;
    link.lastResponse = performance.now();
    link.state = state;
    render(state);
    const now = performance.now();
    if (validStrain(state.hx711)) strainPoints.push({ time: now, raw: state.hx711 });
    drawStrain(state.hx711, now);
    addTravelPoint(state, now);
    drawTravel(state);
    if (recording) {
      void fetch('http://127.0.0.1:8766/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ time: new Date().toISOString(), ...state }),
      }).catch(() => show(recordStatus, 'Recorder disconnected'));
    }
  }

  async function read(link) {
    const decoder = new TextDecoder();
    let remainder = '';
    try {
      while (session === link) {
        const { value, done } = await link.reader.read();
        if (done || session !== link) break;
        const lines = (remainder + decoder.decode(value, { stream: true })).split('\n');
        remainder = lines.pop();
        if (remainder.length > 512) remainder = '';
        for (const line of lines) receive(link, line);
      }
    } catch {
      // Disconnect and allow a fresh connection.
    } finally {
      void close(link, 'USB connection lost. Reconnect the Pico.');
    }
  }

  async function poll(link) {
    if (document.hidden) return;
    const timeout = link.state ? 1500 : 2500;
    if (performance.now() - link.lastResponse > timeout) {
      void close(link, 'No reply from the Pico. Check the stepper firmware.', true);
      return;
    }
    if (link.pollWriting) return;
    link.pollWriting = true;
    try {
      await write(link, 'STATUS');
    } catch {
      void close(link, 'USB connection lost. Reconnect the Pico.');
    } finally {
      link.pollWriting = false;
    }
  }

  connect.addEventListener('click', async () => {
    if (opening) return;
    if (session) {
      void close(session, 'Disconnected', true);
      return;
    }
    if (!navigator.serial) {
      show(status, 'Open this localhost page in desktop Chrome or Edge.');
      return;
    }
    opening = true;
    connect.disabled = true;
    let port;
    try {
      port = await navigator.serial.requestPort();
      await port.open({ baudRate: 115200 });
      await port.setSignals({ dataTerminalReady: true });
      const link = {
        port, reader: port.readable.getReader(), writer: port.writable.getWriter(),
        state: null, lastResponse: performance.now(),
      };
      session = link;
      connect.textContent = 'Disconnect';
      show(connection, 'Waiting for Pico');
      show(status, 'Checking the stepper firmware…');
      void read(link);
      link.poll = setInterval(() => void poll(link), 125);
      void poll(link);
    } catch (error) {
      if (port) { try { await port.close(); } catch { /* Port never opened. */ } }
      show(status, error.name === 'NotFoundError' ? 'No port selected' : 'Could not open the USB serial port');
    } finally {
      opening = false;
      connect.disabled = false;
    }
  });

  async function send(command) {
    const link = session;
    if (!link?.state) return;
    try { await write(link, command); } catch {
      void close(link, 'USB connection lost. Reconnect the Pico.');
    }
  }

  function jog(sign) {
    const link = session;
    if (typeof link?.state?.jog !== 'boolean' || link.state.remaining || !rpm.reportValidity()) return;
    const maxRate = link.state.maxRate ?? 200;
    const pulseRate = Math.min(maxRate, Math.max(1, Math.round(rpm.valueAsNumber * pulsesPerTurn / 60)));
    link.requestedDirection = sign;
    void send('JOG ' + sign * pulseRate);
  }
  for (const button of jogButtons) {
    button.addEventListener('click', () => jog(Number(button.dataset.jog)));
  }
  applyRpm.addEventListener('click', () => {
    const link = session;
    if (link?.state?.jog) jog(link.requestedDirection ?? link.state.direction);
  });
  forceFactor.addEventListener('input', () => {
    const value = forceFactor.valueAsNumber;
    const valid = forceFactor.validity.valid && Number.isFinite(value);
    forceFactorStatus.hidden = valid;
    show(forceFactorStatus, valid ? '' : 'Enter at least 0.01. Using ' + countsPerPound + ' counts/lbf.');
    if (!valid) return;
    countsPerPound = value;
    drawStrain(session?.state?.hx711);
    drawTravel(session?.state);
  });
  forceFactor.addEventListener('change', () => {
    if (!forceFactor.validity.valid || !Number.isFinite(forceFactor.valueAsNumber)) return;
    try {
      localStorage.setItem(forceFactorStorageKey, String(countsPerPound));
    } catch {
      // The current session still uses the new calibration.
    }
  });
  strainZero.addEventListener('click', () => {
    const recent = recentStrain();
    const raw = session?.state?.hx711;
    if (!usableStrain(raw) || recent.length < 3) return;
    strainOffset = Math.round(recent.reduce((total, point) => total + point.raw, 0) / recent.length);
    drawStrain(raw);
    drawTravel(session?.state);
  });
  strainReset.addEventListener('click', () => {
    strainOffset = null;
    drawStrain(session?.state?.hx711);
    drawTravel(session?.state);
  });
  travelFactor.addEventListener('input', () => drawTravel(session?.state));
  travelFactor.addEventListener('change', () => {
    try {
      if (travelFactor.value === '') localStorage.removeItem(travelFactorStorageKey);
      else if (travelFactor.validity.valid && Number.isFinite(travelFactor.valueAsNumber)) {
        localStorage.setItem(travelFactorStorageKey, travelFactor.value);
      }
    } catch {
      // The current session still uses the entered calibration.
    }
  });
  travelZero.addEventListener('click', () => {
    const state = session?.state;
    if (!state) return;
    travelOrigin = state.position;
    travelPoints = [];
    travelGap = false;
    addTravelPoint(state, performance.now());
    drawTravel(state);
  });
  stop.addEventListener('click', () => void send('STOP'));
  record.addEventListener('click', async () => {
    const action = recording ? 'stop' : 'start';
    try {
      const response = await fetch('http://127.0.0.1:8766/' + action, { method: 'POST' });
      if (!response.ok) throw new Error('Recorder unavailable');
      recording = !recording;
      record.textContent = recording ? 'Stop recording' : 'Record test';
      show(recordStatus, recording ? 'Recording to this computer' : 'Recording saved on this computer');
    } catch {
      show(recordStatus, 'Start the local recorder to capture data');
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void send('STOP');
    else if (session) {
      session.lastResponse = performance.now();
      void poll(session);
    }
  });
  render(null);
  drawStrain(null);
  drawTravel(null);
})();
