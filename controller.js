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
    const toRpm = value => value * 60 / pulsesPerTurn;
    const maxRpm = toRpm(maxRate).toFixed(1);
    const speedGauge = root.querySelector('[data-speed-gauge]');
    const fraction = Math.max(0, Math.min(1, speed / maxRate));
    const angle = Math.PI * (1 - fraction);
    rpm.max = maxRpm;
    speedGauge.setAttribute('x2', 80 + 52 * Math.cos(angle));
    speedGauge.setAttribute('y2', 70 - 52 * Math.sin(angle));
    find('[data-speed]').textContent = state ? toRpm(speed).toFixed(1) : '—';
    find('[data-speed-unit]').textContent = 'RPM';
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

  function recentStrain() {
    const cutoff = performance.now() - 1000;
    return strainPoints.filter(({ time, raw }) => time >= cutoff && raw > -8388608 && raw < 8388607);
  }

  function drawStrain(raw, now = performance.now()) {
    strainPoints = strainPoints.filter(point => point.time >= now - strainWindow);
    const offset = strainOffset ?? 0;
    show(find('[data-strain-label]'), strainOffset === null ? 'Plotting raw counts' :
      'Net counts: ' + (validStrain(raw) ? (raw - offset).toLocaleString() : '—'));
    strainZero.disabled = !validStrain(raw) || raw === -8388608 || raw === 8388607 || recentStrain().length < 3;
    strainReset.disabled = strainOffset === null;
    strainBaseline.toggleAttribute('hidden', strainOffset === null || !strainPoints.length);
    if (!strainPoints.length) {
      strainTrace.setAttribute('d', '');
      show(find('[data-strain-high]'), '—');
      show(find('[data-strain-low]'), '—');
      return;
    }
    const values = strainPoints.map(point => point.raw - offset);
    const minimum = Math.min(...values, ...(strainOffset === null ? [] : [0]));
    const maximum = Math.max(...values, ...(strainOffset === null ? [] : [0]));
    const pad = Math.max(1, Math.ceil((maximum - minimum) * 0.08));
    const low = minimum - pad, high = maximum + pad;
    const y = value => (high - value) * 170 / (high - low);
    show(find('[data-strain-high]'), high.toLocaleString());
    show(find('[data-strain-low]'), low.toLocaleString());
    strainBaseline.setAttribute('y1', y(0));
    strainBaseline.setAttribute('y2', y(0));
    const path = strainPoints.map((point, index) => {
      const separated = index === 0 || point.time - strainPoints[index - 1].time > 1000;
      const x = 600 * (1 - (now - point.time) / strainWindow);
      return (separated ? 'M' : 'L') + x.toFixed(1) + ' ' + y(values[index]).toFixed(1);
    }).join(' ');
    strainTrace.setAttribute('d', path);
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
    drawStrain(null);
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
  strainZero.addEventListener('click', () => {
    const recent = recentStrain();
    const raw = session?.state?.hx711;
    if (!validStrain(raw) || recent.length < 3) return;
    strainOffset = Math.round(recent.reduce((total, point) => total + point.raw, 0) / recent.length);
    drawStrain(raw);
  });
  strainReset.addEventListener('click', () => {
    strainOffset = null;
    drawStrain(session?.state?.hx711);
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
})();
