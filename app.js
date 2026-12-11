(() => {
  // --- DOM Elements ---
  const sujudEl = document.getElementById('sujudCount');
  const rakaatEl = document.getElementById('rakaatCount');
  const resetBtn = document.getElementById('resetBtn');
  const settingsBtn = document.getElementById('settingsBtn');
  const closeSettingsBtn = document.getElementById('closeSettingsBtn');
  const settingsModal = document.getElementById('settingsModal');
  const inputModeSelect = document.getElementById('inputMode');
  const cooldownRange = document.getElementById('cooldownRange');
  const cooldownValue = document.getElementById('cooldownValue');
  const cooldownGroup = document.getElementById('cooldownGroup');
  const toneSelect = document.getElementById('toneSelect');
  const testToneBtn = document.getElementById('testToneBtn');
  const statusBadge = document.getElementById('statusBadge');
  const tapArea = document.getElementById('tapArea');
  const video = document.getElementById('sensorVideo');
  const canvas = document.getElementById('sensorCanvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // --- State ---
  let sujud = 0;
  let rakaat = 0;
  let lastTriggerTime = 0;
  let isSujudDown = false;
  let cameraStream = null;
  let sensorLoopId = null;
  let proximitySensor = null;
  let audioCtx = null;
  let wakeLock = null;

  // --- Settings (persisted in localStorage) ---
  const settings = {
    mode: localStorage.getItem('pt_mode') || 'sensor', // 'sensor' | 'touch'
    cooldownMs: parseFloat(localStorage.getItem('pt_cooldown') || '2000'),
    tone: localStorage.getItem('pt_tone') || 'chime', // 'chime' | 'bell' | 'beep' | 'off'
  };

  // --- Audio (Web Audio API) ---
  function getAudioContext() {
    if (!audioCtx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) audioCtx = new AudioContext();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    return audioCtx;
  }

  function playTone(toneType = settings.tone) {
    if (toneType === 'off') return;
    const ac = getAudioContext();
    if (!ac) return;

    const now = ac.currentTime;

    if (toneType === 'chime') {
      playOsc(ac, 523.25, now, 0.25, 'sine', 0.35);       // C5
      playOsc(ac, 659.25, now + 0.15, 0.35, 'sine', 0.35); // E5
    } else if (toneType === 'bell') {
      playOsc(ac, 880, now, 0.6, 'triangle', 0.35);
    } else if (toneType === 'beep') {
      playOsc(ac, 740, now, 0.12, 'square', 0.2);
      playOsc(ac, 740, now + 0.18, 0.12, 'square', 0.2);
    }
  }

  function playOsc(ac, freq, startTime, duration, type, peakGain) {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(startTime);
    osc.stop(startTime + duration);
  }

  // --- Counter Logic ---
  function incrementSujud() {
    const now = Date.now();
    if (now - lastTriggerTime < settings.cooldownMs) return;
    lastTriggerTime = now;

    if (sujud === 0) {
      sujud = 1;
    } else {
      sujud = 0;
      rakaat += 1;
      if (rakaat === 2 || rakaat === 4) {
        playTone();
      }
    }
    renderCounters();
  }

  function resetCounters() {
    sujud = 0;
    rakaat = 0;
    isSujudDown = false;
    lastTriggerTime = 0;
    renderCounters();
  }

  function renderCounters() {
    sujudEl.textContent = sujud;
    rakaatEl.textContent = rakaat;
  }

  // --- Wake Lock (Keep Screen On) ---
  async function requestWakeLock() {
    if ('wakeLock' in navigator) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
      } catch (_) {
        // Ignore if battery saver or browser blocks wake lock
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
    }
  });

  // --- Sensor Mode (ProximitySensor or Front Camera Light Obstruction) ---
  function stopSensor() {
    if (sensorLoopId) {
      cancelAnimationFrame(sensorLoopId);
      sensorLoopId = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    if (proximitySensor) {
      try {
        proximitySensor.stop();
      } catch (_) {}
      proximitySensor = null;
    }
    statusBadge.classList.remove('sujud-active');
  }

  async function startSensor() {
    stopSensor();
    if (settings.mode !== 'sensor') {
      statusBadge.textContent = 'وضع اللمس (المس الشاشة للعدّ)';
      return;
    }

    // 1. Try native ProximitySensor API if available
    if ('ProximitySensor' in window) {
      try {
        proximitySensor = new ProximitySensor();
        proximitySensor.addEventListener('reading', () => {
          const near = proximitySensor.near;
          handleProximityState(near);
        });
        proximitySensor.start();
        statusBadge.textContent = 'مستشعر التقارب نشط';
        return;
      } catch (_) {
        proximitySensor = null;
      }
    }

    // 2. Fallback: Front Camera Ambient Light / Obstruction Detection (100% local)
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: 64, height: 64 },
          audio: false,
        });
        video.srcObject = cameraStream;
        await video.play();
        statusBadge.textContent = 'حساس الشاشة نشط (الكاميرا الأمامية)';
        monitorCameraBrightness();
      } catch (err) {
        statusBadge.textContent = 'تعذر تشغيل الحساس - استخدم وضع اللمس';
      }
    } else {
      statusBadge.textContent = 'الحساس غير مدعوم - استخدم وضع اللمس';
    }
  }

  function handleProximityState(isNear) {
    if (isNear && !isSujudDown) {
      isSujudDown = true;
      statusBadge.classList.add('sujud-active');
    } else if (!isNear && isSujudDown) {
      isSujudDown = false;
      statusBadge.classList.remove('sujud-active');
      incrementSujud();
    }
  }

  function monitorCameraBrightness() {
    let baseline = null;
    const DARK_RATIO = 0.42; // 58% drop in brightness = head/object covering screen

    function checkFrame() {
      if (settings.mode !== 'sensor' || !cameraStream) return;

      if (video.readyState >= 2) {
        ctx.drawImage(video, 0, 0, 32, 32);
        const data = ctx.getImageData(0, 0, 32, 32).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
        }
        const avgBrightness = sum / (data.length / 4);

        if (baseline === null) {
          baseline = avgBrightness;
        } else if (!isSujudDown) {
          // Slowly adapt baseline to ambient light changes when not in sujud
          baseline = baseline * 0.98 + avgBrightness * 0.02;
        }

        const threshold = Math.max(12, baseline * DARK_RATIO);
        const isCovered = avgBrightness < threshold;
        handleProximityState(isCovered);
      }

      sensorLoopId = requestAnimationFrame(checkFrame);
    }

    sensorLoopId = requestAnimationFrame(checkFrame);
  }

  // --- Touch Mode ---
  tapArea.addEventListener('click', (e) => {
    if (settings.mode !== 'touch') return;
    if (
      e.target.closest('#resetBtn') ||
      e.target.closest('#settingsBtn') ||
      e.target.closest('#settingsModal')
    ) {
      return;
    }
    getAudioContext(); // Unlock audio on user gesture
    incrementSujud();
  });

  // --- UI & Settings Events ---
  resetBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    getAudioContext();
    resetCounters();
  });

  settingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    settingsModal.classList.remove('hidden');
  });

  closeSettingsBtn.addEventListener('click', () => {
    settingsModal.classList.add('hidden');
  });

  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) {
      settingsModal.classList.add('hidden');
    }
  });

  inputModeSelect.value = settings.mode;
  cooldownRange.value = (settings.cooldownMs / 1000).toFixed(1);
  cooldownValue.textContent = (settings.cooldownMs / 1000).toFixed(1);
  toneSelect.value = settings.tone;
  cooldownGroup.style.display = settings.mode === 'sensor' ? 'flex' : 'none';

  inputModeSelect.addEventListener('change', () => {
    settings.mode = inputModeSelect.value;
    localStorage.setItem('pt_mode', settings.mode);
    cooldownGroup.style.display = settings.mode === 'sensor' ? 'flex' : 'none';
    startSensor();
  });

  cooldownRange.addEventListener('input', () => {
    const sec = parseFloat(cooldownRange.value);
    cooldownValue.textContent = sec.toFixed(1);
    settings.cooldownMs = sec * 1000;
    localStorage.setItem('pt_cooldown', String(settings.cooldownMs));
  });

  toneSelect.addEventListener('change', () => {
    settings.tone = toneSelect.value;
    localStorage.setItem('pt_tone', settings.tone);
  });

  testToneBtn.addEventListener('click', () => {
    getAudioContext();
    playTone(toneSelect.value);
  });

  // --- Service Worker Registration ---
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // --- Init ---
  renderCounters();
  requestWakeLock();
  startSensor();
})();
