/* =========================================================================
   app.js — 화면 조작 · 파형 · A/B · 내보내기
   ========================================================================= */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  const engine = new MasteringEngine();

  const state = {
    file: null,
    info: null,
    srcCh: null,
    params: Master.defaults('kr'),
    ab: 'A',
    match: true,
    estimate: null,
    sourcePeaks: null,
    masterPeaks: null,
    analyzed: false,
    exporting: false,
    previewBusy: false,
    previewDirty: false,
    previewTimer: null,
    scrub: false,
    lastScrubAt: 0,
    exportSr: 44100,
    exportBd: 16,
    lastExport: null,
    monitorDb: 0,
    fileGen: 0,
  };

  /* ── 표기 도우미 ───────────────────────────────────────────────────── */
  const MINUS = '\u2212';
  const fmtTime = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return m + ':' + String(sec).padStart(2, '0');
  };
  const signed = (v, d) => {
    if (!isFinite(v)) return '—';
    const x = Math.abs(v) < 0.05 ? 0 : v;
    return (x < 0 ? MINUS : '') + Math.abs(x).toFixed(d === undefined ? 1 : d);
  };
  const fmtLufs = (v) => (isFinite(v) ? signed(v, 1) : '—');
  const fmtDb = (v, unit) => (!isFinite(v) ? '—' : signed(v, 1) + (unit || ' dB'));
  const fmtBytes = (b) => (b >= 1024 * 1024 ? (b / 1024 / 1024).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB');

  function toast(msg, ms) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { el.hidden = true; }, 220);
    }, ms || 2600);
  }

  /* ── 프리셋 카드 ───────────────────────────────────────────────────── */
  function renderPresets() {
    const wrap = $('#presets');
    wrap.innerHTML = Master.PRESET_ORDER.map((k) => {
      const p = Master.PRESETS[k];
      return (
        '<button type="button" class="preset" data-preset="' + k + '">' +
        '<span class="p-top"><b>' + p.label + '</b><i>' + p.sub + '</i></span>' +
        '<span class="p-val">' + signed(p.targetLufs, 1) + ' LUFS <em>·</em> ' + signed(p.ceiling, 1) + ' dBTP</span>' +
        '<span class="p-note">' + p.note + '</span>' +
        '</button>'
      );
    }).join('');
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-preset]');
      if (!b) return;
      const key = b.dataset.preset;
      Master.applyPreset(state.params, key);
      syncControls();
      schedulePreview(10);
      if (state.estimate) toast(Master.PRESETS[key].label + ' 프리셋을 적용했어요.');
    });
  }

  /* ── 컨트롤 ↔ 상태 ─────────────────────────────────────────────────── */
  const EQ_KEYS = ['low', 'lowMid', 'mid', 'high', 'air'];
  const EQ_IDS = { low: 'eqLow', lowMid: 'eqLowMid', mid: 'eqMid', high: 'eqHigh', air: 'eqAir' };

  function syncControls() {
    const p = state.params;
    EQ_KEYS.forEach((k) => {
      const el = $('#' + EQ_IDS[k]);
      el.value = p.eq[k];
      $('#' + EQ_IDS[k] + 'V').textContent = p.eq[k] > 0 ? '+' + p.eq[k].toFixed(1) : p.eq[k].toFixed(1);
    });
    $('#compAmount').value = p.comp;
    $('#compAmountV').textContent = p.comp;
    $('#compThreshold').value = p.compThreshold;
    $('#compThresholdV').textContent = signed(p.compThreshold, 0) + ' dB';
    $('#width').value = p.width;
    $('#widthV').textContent = p.width + '%';
    $('#targetLufs').value = p.targetLufs;
    $('#targetLufsV').textContent = signed(p.targetLufs, 1) + ' LUFS';
    $('#ceiling').value = p.ceiling;
    $('#ceilingV').textContent = signed(p.ceiling, 1) + ' dBTP';
    $('#targetRead').textContent = signed(p.targetLufs, 1);
    $('#ceilingRead').textContent = signed(p.ceiling, 1) + ' dBTP';

    const key = Master.currentPreset(p);
    $('#presetName').textContent = key === 'custom' ? '직접 조정' : Master.PRESETS[key].label;
    $$('#presets .preset').forEach((b) => b.classList.toggle('on', b.dataset.preset === key));
  }

  function readControlParams() {
    const p = state.params;
    EQ_KEYS.forEach((k) => { p.eq[k] = parseFloat($('#' + EQ_IDS[k]).value); });
    p.comp = parseInt($('#compAmount').value, 10);
    p.compThreshold = parseInt($('#compThreshold').value, 10);
    p.width = parseInt($('#width').value, 10);
    p.targetLufs = parseFloat($('#targetLufs').value);
    p.ceiling = parseFloat($('#ceiling').value);
    p.preset = Master.currentPreset(p);
  }

  function bindSliders() {
    const ids = ['eqLow', 'eqLowMid', 'eqMid', 'eqHigh', 'eqAir', 'compAmount', 'compThreshold', 'width', 'targetLufs', 'ceiling'];
    ids.forEach((id) => {
      const el = $('#' + id);
      el.addEventListener('input', () => {
        readControlParams();
        syncControls();
        engine.setParams(state.params);
        schedulePreview(320);
      });
    });
    $('#btnReset').addEventListener('click', () => {
      const key = Master.currentPreset(state.params) === 'custom' ? 'kr' : Master.currentPreset(state.params);
      Master.applyPreset(state.params, key);
      syncControls();
      engine.setParams(state.params);
      schedulePreview(10);
    });
  }

  /* ── 음원 불러오기 ─────────────────────────────────────────────────── */
  function sniffSampleRate(buf) {
    const dv = new DataView(buf);
    try {
      if (buf.byteLength > 44) {
        const riff = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
        const wave = String.fromCharCode(dv.getUint8(8), dv.getUint8(9), dv.getUint8(10), dv.getUint8(11));
        if (riff === 'RIFF' && wave === 'WAVE') {
          let off = 12;
          while (off + 8 < buf.byteLength) {
            const id = String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
            const size = dv.getUint32(off + 4, true);
            if (id === 'fmt ') {
              const r = dv.getUint32(off + 12, true);
              if (r > 4000 && r < 400000) return r;
              break;
            }
            off += 8 + size + (size % 2);
          }
        }
      }
      const n = Math.min(buf.byteLength - 4, 200000);
      for (let i = 0; i < n; i++) {
        if (dv.getUint8(i) !== 0xff || (dv.getUint8(i + 1) & 0xe0) !== 0xe0) continue;
        const b2 = dv.getUint8(i + 1);
        const ver = (b2 >> 3) & 3;
        const layer = (b2 >> 1) & 3;
        const b3 = dv.getUint8(i + 2);
        const brIdx = (b3 >> 4) & 0xf;
        const srIdx = (b3 >> 2) & 3;
        if (ver === 1 || layer === 0 || brIdx === 0xf || srIdx === 3) continue;
        const base = [44100, 48000, 32000][srIdx];
        return ver === 3 ? base : ver === 2 ? base / 2 : base / 4;
      }
    } catch (e) { /* 헤더를 못 읽으면 브라우저 기본값 사용 */ }
    return 0;
  }

  function setBusyLabel(txt) {
    $('#fileSub').textContent = txt;
  }

  async function loadFile(file) {
    if (!file || state.exporting) return;
    const ok = (file.type && file.type.indexOf('audio/') === 0) || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file.name);
    if (!ok) { toast('음원 파일(MP3·WAV)을 골라 주세요.'); return; }

    $('#fileName').textContent = file.name;
    setBusyLabel('음원을 여는 중…');
    $('#btnExport').disabled = true;
    state.analyzed = false;
    state.estimate = null;
    state.masterPeaks = null;
    state.sourcePeaks = null;
    $('#exportResult').hidden = true;
    $('#waveHint').textContent = '음원을 여는 중…';

    try {
      const data = await file.arrayBuffer();
      const rate = sniffSampleRate(data);
      const buf = await engine.decode(data, rate || 0);
      const dur = buf.duration;
      const chCount = buf.numberOfChannels;
      const L = buf.getChannelData(0);
      const R = chCount > 1 ? buf.getChannelData(1) : L.slice();
      state.srcCh = [L, R];
      state.file = { name: file.name, size: file.size };
      state.fileGen++;
      state.info = {
        name: file.name,
        duration: dur,
        sampleRate: buf.sampleRate,
        channels: chCount,
        fileRate: rate,
      };
      state.sourcePeaks = DSP.peakEnvelope(state.srcCh, 1600);
      state.masterPeaks = null;
      engine.setAB(state.ab);
      engine.setMatch(state.match);
      if (state.lastExport && state.lastExport.url) {
        URL.revokeObjectURL(state.lastExport.url);
        state.lastExport = null;
      }

      $('#statDur').textContent = fmtTime(dur);
      $('#statRate').textContent = (buf.sampleRate / 1000).toFixed(1).replace('.0', '') + ' kHz';
      $('#statCh').textContent = chCount > 1 ? '스테레오' : '모노';
      $('#statPeak').textContent = '계산 중…';
      $('#statLufs').textContent = '계산 중…';
      $('#statTp').textContent = '계산 중…';
      $('#tDur').textContent = fmtTime(dur);
      $('#tCur').textContent = '0:00';
      $('#dropzone').classList.add('hide');
      updateTransportButtons();

      const base = file.name.replace(/\.[^.]+$/, '');
      if (!$('#exportName').value || $('#exportName').dataset.auto !== '0') {
        $('#exportName').value = base + '_master';
        $('#exportName').dataset.auto = '1';
      }

      setBusyLabel('음원을 분석하는 중…');
      drawWave();

      const meas = await DSP.measure(state.srcCh, buf.sampleRate);
      state.info.lufs = meas.lufs;
      state.info.peakDb = meas.peakDb;
      state.info.truePeakDb = meas.truePeakDb;
      state.analyzed = true;

      $('#statPeak').textContent = fmtDb(Math.max(meas.peakDb, -99));
      $('#statLufs').textContent = fmtLufs(meas.lufs) + ' LUFS';
      $('#statTp').textContent = fmtDb(meas.truePeakDb);
      $('#btnExport').disabled = false;
      setBusyLabel(Math.round(buf.sampleRate / 100) / 10 + 'kHz · ' + (chCount > 1 ? '스테레오' : '모노') + ' · 기기 안에서만 처리');
      $('#waveHint').textContent = '파형을 누르면 그 위치로 이동해요';

      engine.setMatchDb(0);
      schedulePreview(30);
    } catch (err) {
      console.error(err);
      $('#fileName').textContent = '음원을 불러오세요';
      setBusyLabel('이 파일을 열지 못했어요. 다른 MP3·WAV 파일로 해 보세요.');
      $('#waveHint').textContent = '음원을 열지 못했어요';
      toast('음원을 열지 못했어요. MP3나 WAV 파일인지 확인해 주세요.', 3600);
    }
  }

  /* ── 마스터 미리 계산 ──────────────────────────────────────────────── */
  function schedulePreview(delay) {
    if (!state.analyzed) return;
    clearTimeout(state.previewTimer);
    state.previewTimer = setTimeout(runPreview, delay === undefined ? 320 : delay);
  }

  async function runPreview() {
    if (!state.analyzed) return;
    if (state.previewBusy) { state.previewDirty = true; return; }
    state.previewBusy = true;
    state.previewDirty = false;
    const gen = state.fileGen;
    $('#estimateLufs').textContent = '…';
    $('#statusText').textContent = '마스터를 미리 계산하는 중이에요…';
    const params = JSON.parse(JSON.stringify(state.params));
    const fs = state.info.sampleRate;
    try {
      const res = await Master.master(state.srcCh, fs, params, {
        maxPasses: 3,
        buckets: 1600,
        onProgress: () => {},
      });
      if (gen !== state.fileGen) return;   // 계산 중에 다른 음원을 열었으면 버립니다
      state.estimate = res;
      state.masterPeaks = res.peaks;
      engine.setMatchDb((state.info.lufs || 0) - res.lufs);
      updateEstimateUI();
      drawWave();
    } catch (err) {
      console.error(err);
      if (gen === state.fileGen) $('#statusText').textContent = '미리 계산에 실패했어요. 잠시 뒤 다시 시도해 주세요.';
    } finally {
      state.previewBusy = false;
      if (state.previewDirty) { state.previewDirty = false; schedulePreview(80); }
    }
  }

  function gaugePct(v) {
    return Math.max(0, Math.min(1, (v + 20) / 14));
  }

  function updateEstimateUI() {
    const res = state.estimate;
    const p = state.params;
    if (!res) return;
    $('#estimateLufs').textContent = fmtLufs(res.lufs);
    $('#estimateTp').textContent = fmtDb(res.truePeakDb);
    $('#grRead').textContent = res.reductionDb < -0.05 ? signed(res.reductionDb, 1) + ' dB' : '0.0 dB';
    const diff = res.lufs - p.targetLufs;
    $('#errRead').textContent = (Math.abs(diff) < 0.05 ? '0.0' : signed(diff, 1)) + ' LU';
    $('#gaugeFill').style.width = (gaugePct(res.lufs) * 100).toFixed(1) + '%';
    $('#gaugeTarget').style.left = (gaugePct(p.targetLufs) * 100).toFixed(1) + '%';

    const err = res.lufs - p.targetLufs;
    if (res.unreachable) {
      $('#statusText').textContent =
        '리미터 상한(' + signed(p.ceiling, 1) + ' dBTP) 때문에 목표 ' + signed(p.targetLufs, 1) +
        ' LUFS보다 ' + Math.abs(err).toFixed(1) + ' LU 낮게 맞춰졌어요. 상한을 조금 올리면 목표에 닿습니다.';
    } else if (Math.abs(err) <= 0.3) {
      $('#statusText').textContent =
        '목표 ' + signed(p.targetLufs, 1) + ' LUFS에 맞춰졌어요. 재생하며 A와 B를 눌러 비교해 보세요.';
    } else {
      $('#statusText').textContent = '목표와 ' + Math.abs(err).toFixed(1) + ' LU 차이가 있어요. 슬라이더로 음압을 조정할 수 있습니다.';
    }
  }

  /* ── 파형 그리기 ───────────────────────────────────────────────────── */
  const wave = $('#wave');
  const wctx = wave.getContext('2d');

  function canvasSize() {
    const dpr = window.devicePixelRatio || 1;
    const w = wave.clientWidth || 800;
    const h = wave.clientHeight || 200;
    if (wave.width !== Math.round(w * dpr) || wave.height !== Math.round(h * dpr)) {
      wave.width = Math.round(w * dpr);
      wave.height = Math.round(h * dpr);
    }
    wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function drawEnvelope(peaks, color, gain, w, h, x0, x1) {
    if (!peaks) return;
    const n = peaks.min.length;
    const mid = h / 2;
    const amp = (h / 2 - 12) * gain;
    const xa = x0 || 0;
    const xb = x1 === undefined ? w : x1;
    wctx.fillStyle = color;
    for (let px = Math.floor(xa); px < xb; px++) {
      const i = Math.floor(((px - 0) / w) * n);
      if (i < 0 || i >= n) continue;
      const top = mid - peaks.max[i] * amp;
      const bot = mid - peaks.min[i] * amp;
      wctx.fillRect(px, top, 1, Math.max(1, bot - top));
    }
  }

  function drawWave() {
    const { w, h } = canvasSize();
    wctx.clearRect(0, 0, w, h);

    // 배경
    const g = wctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#141a1d');
    g.addColorStop(1, '#0f1416');
    wctx.fillStyle = g;
    wctx.fillRect(0, 0, w, h);

    // 시간 눈금
    const dur = state.info ? state.info.duration : 0;
    wctx.strokeStyle = 'rgba(255,255,255,.055)';
    wctx.fillStyle = 'rgba(214,222,226,.42)';
    wctx.font = '10px system-ui, sans-serif';
    wctx.lineWidth = 1;
    const steps = Math.max(2, Math.min(10, Math.floor(w / 90)));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round((i / steps) * w) + 0.5;
      wctx.beginPath();
      wctx.moveTo(x, 0);
      wctx.lineTo(x, h);
      wctx.stroke();
      if (dur) wctx.fillText(fmtTime((i / steps) * dur), Math.min(x + 4, w - 34), 12);
    }
    // 0선
    wctx.strokeStyle = 'rgba(255,255,255,.12)';
    wctx.beginPath();
    wctx.moveTo(0, Math.round(h / 2) + 0.5);
    wctx.lineTo(w, Math.round(h / 2) + 0.5);
    wctx.stroke();

    if (state.sourcePeaks) {
      drawEnvelope(state.sourcePeaks, 'rgba(126,146,158,.85)', 1, w, h);
      if (state.masterPeaks) {
        drawEnvelope(state.masterPeaks, 'rgba(240,178,60,.42)', 1, w, h);
      }
    } else {
      wctx.fillStyle = 'rgba(200,210,215,.35)';
      wctx.font = '13px system-ui, sans-serif';
      wctx.textAlign = 'center';
      wctx.fillText('음원을 불러오면 여기에 파형이 그려집니다', w / 2, h / 2 + 40);
      wctx.textAlign = 'start';
    }

    const pos = engine.position();
    if (dur > 0) {
      const x = (pos / dur) * w;
      // 지나간 구간 표시
      wctx.fillStyle = 'rgba(255,255,255,.045)';
      wctx.fillRect(0, 0, x, h);
      wctx.fillStyle = '#f0b23c';
      wctx.fillRect(x - 1, 0, 2, h);
      wctx.beginPath();
      wctx.arc(x, 6, 3.5, 0, Math.PI * 2);
      wctx.fill();
    }
  }

  function timeFromEvent(e) {
    const r = wave.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    return (x / r.width) * (state.info ? state.info.duration : 0);
  }

  function bindWave() {
    wave.addEventListener('pointerdown', (e) => {
      if (!state.info) return;
      state.scrub = true;
      wave.setPointerCapture(e.pointerId);
      engine.seek(timeFromEvent(e));
      drawWave();
    });
    wave.addEventListener('pointermove', (e) => {
      if (!state.scrub || !state.info) return;
      const now = performance.now();
      if (now - state.lastScrubAt < 120) return;
      state.lastScrubAt = now;
      engine.seek(timeFromEvent(e));
      drawWave();
    });
    const end = (e) => {
      if (!state.scrub) return;
      state.scrub = false;
      if (state.info) engine.seek(timeFromEvent(e));
      drawWave();
    };
    wave.addEventListener('pointerup', end);
    wave.addEventListener('pointercancel', () => { state.scrub = false; });
    window.addEventListener('resize', () => drawWave());
  }

  /* ── 재생 · A/B ────────────────────────────────────────────────────── */
  function updateTransportButtons() {
    const playing = engine.playing;
    $('#playIcon').textContent = playing ? '❚❚' : '▶';
    $('#playText').textContent = playing ? '일시정지' : '재생';
    $('#btnPlay').classList.toggle('playing', playing);
  }

  function setAB(ab) {
    state.ab = ab;
    engine.setAB(ab);
    $$('.ab button').forEach((b) => b.classList.toggle('on', b.dataset.ab === ab));
    if (ab === 'B' && !setAB._tipped) {
      setAB._tipped = true;
      toast('B는 마스터링을 거친 소리예요. A와 번갈아 눌러 비교해 보세요.');
    }
  }

  function bindTransport() {
    $('#btnPlay').addEventListener('click', () => {
      if (!state.info) { $('#fileInput').click(); return; }
      if (engine.playing) engine.pause(); else engine.play();
      updateTransportButtons();
      drawWave();
    });
    $$('.ab button').forEach((b) => {
      b.addEventListener('click', () => setAB(b.dataset.ab));
    });
    $('#matchChk').addEventListener('change', (e) => {
      state.match = e.target.checked;
      engine.setMatch(state.match);
    });
    $('#volRange').addEventListener('input', (e) => {
      const db = parseFloat(e.target.value);
      state.monitorDb = db;
      $('#volV').textContent = (db > 0 ? '+' : '') + db + ' dB';
      if (engine.monitor) engine.monitor.gain.value = DSP.dbToLin(db);
    });
    engine.onEnd = () => {
      updateTransportButtons();
      drawWave();
    };
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!state.info) return;
        if (engine.playing) engine.pause(); else engine.play();
        updateTransportButtons();
      } else if (e.key === 'a' || e.key === 'A') {
        setAB('A');
      } else if (e.key === 'b' || e.key === 'B') {
        setAB('B');
      }
    });
  }

  /* ── 내보내기 ──────────────────────────────────────────────────────── */
  function bindExport() {
    $$('#srSeg button').forEach((b) => {
      b.addEventListener('click', () => {
        state.exportSr = parseInt(b.dataset.sr, 10);
        $$('#srSeg button').forEach((x) => x.classList.toggle('on', x === b));
      });
    });
    $$('#bdSeg button').forEach((b) => {
      b.addEventListener('click', () => {
        state.exportBd = parseInt(b.dataset.bd, 10);
        $$('#bdSeg button').forEach((x) => x.classList.toggle('on', x === b));
      });
    });
    $('#exportName').addEventListener('input', (e) => { e.target.dataset.auto = '0'; });
    $('#btnExport').addEventListener('click', doExport);
  }

  function sanitizeName(name) {
    let n = (name || '').trim().replace(/[\\/:*?"<>|]+/g, '_');
    if (!n) n = 'master';
    if (!/\.wav$/i.test(n)) n += '.wav';
    return n;
  }

  function exportProgress(ratio, msg) {
    $('#exportBar').style.width = Math.max(0, Math.min(100, ratio * 100)).toFixed(1) + '%';
    if (msg) $('#exportMsg').textContent = msg;
  }

  async function doExport() {
    if (!state.info || state.exporting || !state.analyzed) return;
    const sr = state.exportSr;
    const bd = state.exportBd;
    const dither = bd === 16 && $('#ditherChk').checked;
    const name = sanitizeName($('#exportName').value || state.info.name.replace(/\.[^.]+$/, '') + '_master');
    if (!$('#exportName').value) $('#exportName').value = name.replace(/\.wav$/i, '');

    state.exporting = true;
    $('#btnExport').disabled = true;
    $('#btnExport').textContent = '내보내는 중…';
    $('#exportProgress').hidden = false;
    $('#exportResult').hidden = true;
    exportProgress(0.01, '준비 중…');

    const params = JSON.parse(JSON.stringify(state.params));
    const srcRate = state.info.sampleRate;
    try {
      let work = state.srcCh;
      let rate = srcRate;
      if (sr !== srcRate) {
        exportProgress(0.03, '샘플레이트 ' + (sr / 1000) + 'kHz로 변환하는 중…');
        work = await DSP.resample(state.srcCh, srcRate, sr, {
          progress: (r) => exportProgress(0.03 + r * 0.12, '샘플레이트 ' + (sr / 1000) + 'kHz로 변환하는 중…'),
        });
        rate = sr;
      }

      const res = await Master.master(work, sr, params, {
        maxPasses: 3,
        keepChannels: true,
        buckets: 1600,
        onProgress: (kind, ratio, stage) => {
          if (kind === 'stage') {
            const label = {
              eq: 'EQ를 적용하는 중…',
              comp: '컴프레서를 거는 중…',
              width: '스테레오 폭을 맞추는 중…',
              limit: '트루피크 리미터를 거는 중…',
            }[stage] || '마스터링하는 중…';
            exportProgress(0.16 + ratio * 0.7, label);
          } else {
            const pct = 0.16 + ratio * 0.7;
            exportProgress(pct, pct < 0.45 ? 'EQ·컴프레서 처리 중…' : pct < 0.8 ? '음압 ' + signed(params.targetLufs, 1) + ' LUFS에 맞추는 중…' : '트루피크 확인 중…');
          }
        },
      });

      state.estimate = res;
      state.masterPeaks = res.peaks;
      engine.setMatchDb((state.info.lufs || 0) - res.lufs);
      updateEstimateUI();
      drawWave();

      exportProgress(0.9, 'WAV 파일을 만드는 중…');
      await new Promise((r) => setTimeout(r, 20));
      const wavBuf = DSP.encodeWav(res.channels, sr, bd, dither);
      const blob = new Blob([wavBuf], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);

      if (state.lastExport && state.lastExport.url) URL.revokeObjectURL(state.lastExport.url);
      const bytes = blob.size;
      state.lastExport = {
        filename: name,
        sampleRate: sr,
        bitDepth: bd,
        channels: 2,
        bytes,
        lufs: res.lufs,
        truePeakDb: res.truePeakDb,
        duration: res.channels[0].length / sr,
        url,
      };

      const a = $('#resDownload');
      a.href = url;
      a.download = name;
      $('#resName').textContent = name;
      $('#resFormat').textContent = (sr / 1000).toFixed(1).replace('.0', '') + ' kHz · ' + bd + '-bit PCM · 스테레오';
      $('#resDur').textContent = fmtTime(state.lastExport.duration);
      $('#resSize').textContent = fmtBytes(bytes);
      $('#resLufs').textContent = fmtLufs(res.lufs) + ' LUFS';
      $('#resTp').textContent = fmtDb(res.truePeakDb) + 'TP';
      $('#exportResult').hidden = false;

      const clickA = document.createElement('a');
      clickA.href = url;
      clickA.download = name;
      document.body.appendChild(clickA);
      clickA.click();
      clickA.remove();

      exportProgress(1, '완료');
      setTimeout(() => { $('#exportProgress').hidden = true; }, 500);
      toast('WAV 파일을 내보냈어요 · ' + fmtBytes(bytes));
      if (res.unreachable) {
        setTimeout(() => toast('목표 음압에 ' + Math.abs(res.errorLu).toFixed(1) + ' LU 못 미쳤어요. 리미터 상한을 올려 보세요.', 4200), 1800);
      }
    } catch (err) {
      console.error(err);
      $('#exportProgress').hidden = true;
      toast('내보내기에 실패했어요. 다시 시도해 주세요.', 3600);
    }
    state.exporting = false;
    $('#btnExport').disabled = false;
    $('#btnExport').textContent = '다시 내보내기';
  }

  /* ── 도움말 ────────────────────────────────────────────────────────── */
  function bindHelp() {
    $('#btnHelp').addEventListener('click', () => { $('#helpModal').hidden = false; });
    $('#btnHelpClose').addEventListener('click', () => { $('#helpModal').hidden = true; });
    $('#helpModal').addEventListener('click', (e) => {
      if (e.target.id === 'helpModal') $('#helpModal').hidden = true;
    });
    $('#btnOpen').addEventListener('click', () => $('#fileInput').click());
    $('#fileInput').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) loadFile(f);
      e.target.value = '';
    });
    const panel = $('#wavePanel');
    ['dragenter', 'dragover'].forEach((ev) => panel.addEventListener(ev, (e) => {
      e.preventDefault();
      panel.classList.add('drag');
    }));
    ['dragleave', 'drop'].forEach((ev) => panel.addEventListener(ev, (e) => {
      e.preventDefault();
      if (ev === 'drop' || !panel.contains(e.relatedTarget)) panel.classList.remove('drag');
    }));
    panel.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });
    $('#dropzone').addEventListener('click', () => $('#fileInput').click());
  }

  /* ── 프레임 루프 ───────────────────────────────────────────────────── */
  let lastDrawTime = 0;
  function frame(now) {
    if (state.info) {
      const pos = engine.position();
      $('#tCur').textContent = fmtTime(pos);
      if (now - lastDrawTime > 40) {
        lastDrawTime = now;
        drawWave();
      }
      updateTransportButtons();
    }
    if (engine.playing) {
      const lv = engine.readMomentary(now);
      $('#liveLufs').textContent = isFinite(lv) ? fmtLufs(lv) : '—';
      const pct = Math.max(0, Math.min(1, (lv + 34) / 28));
      $('#meterFill').style.width = (pct * 100).toFixed(0) + '%';
    } else {
      $('#liveLufs').textContent = '—';
      $('#meterFill').style.width = '0%';
    }
    requestAnimationFrame(frame);
  }

  /* ── 시작 ──────────────────────────────────────────────────────────── */
  function init() {
    renderPresets();
    bindSliders();
    bindWave();
    bindTransport();
    bindExport();
    bindHelp();
    syncControls();
    engine.setParams(state.params);
    drawWave();
    requestAnimationFrame(frame);
    updateEstimateUI();

    window.MasteringApp = {
      state,
      engine,
      loadFile,
      setAB,
      doExport,
      getDebug() {
        return {
          ready: !!state.analyzed,
          file: state.info,
          params: state.params,
          ab: state.ab,
          match: state.match,
          estimate: state.estimate,
          lastExport: state.lastExport
            ? {
                filename: state.lastExport.filename,
                sampleRate: state.lastExport.sampleRate,
                bitDepth: state.lastExport.bitDepth,
                bytes: state.lastExport.bytes,
                lufs: state.lastExport.lufs,
                truePeakDb: state.lastExport.truePeakDb,
                duration: state.lastExport.duration,
              }
            : null,
        };
      },
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
