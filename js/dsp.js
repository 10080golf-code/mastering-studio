/* =========================================================================
   dsp.js — 마스터링 DSP 코어 (화면과 무관한 순수 계산)
   · Biquad EQ · 컴프레서 · 스테레오 폭 · 트루피크 리미터
   · ITU-R BS.1770-4 K-weighting 음압(LUFS) 측정
   · 4배 오버샘플링 트루피크 측정 · 고품질 리샘플링 · WAV 인코딩
   브라우저 안에서만 돌며 서버로 아무것도 보내지 않습니다.
   ========================================================================= */
(function (global) {
  'use strict';

  const DSP = {};

  const dbToLin = (d) => Math.pow(10, d / 20);
  const linToDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
  DSP.dbToLin = dbToLin;
  DSP.linToDb = linToDb;

  /* 화면을 막지 않도록 잠깐 양보하는 타이머 */
  DSP.ticker = function (budgetMs) {
    let last = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const budget = budgetMs || 90;
    return async function tick(force) {
      const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      if (force || now - last > budget) {
        last = now;
        await new Promise((r) => setTimeout(r, 0));
      }
    };
  };

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  DSP.clamp = clamp;

  /* ── Biquad 계수 (RBJ Audio EQ Cookbook) ─────────────────────────────── */
  function norm(b0, b1, b2, a0, a1, a2) {
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }

  DSP.peaking = function (fs, f0, Q, gainDb) {
    if (!gainDb) return null;
    const A = Math.pow(10, gainDb / 40);
    const w = (2 * Math.PI * f0) / fs;
    const cs = Math.cos(w), sn = Math.sin(w);
    const alpha = sn / (2 * Q);
    return norm(1 + alpha * A, -2 * cs, 1 - alpha * A,
                1 + alpha / A, -2 * cs, 1 - alpha / A);
  };

  DSP.lowShelf = function (fs, f0, gainDb, S) {
    if (!gainDb) return null;
    S = S || 1;
    const A = Math.pow(10, gainDb / 40);
    const w = (2 * Math.PI * f0) / fs;
    const cs = Math.cos(w), sn = Math.sin(w);
    const alpha = (sn / 2) * Math.sqrt((A + 1 / A) * (1 / S - 1) + 2);
    const tsa = 2 * Math.sqrt(A) * alpha;
    return norm(
      A * (A + 1 - (A - 1) * cs + tsa),
      2 * A * (A - 1 - (A + 1) * cs),
      A * (A + 1 - (A - 1) * cs - tsa),
      A + 1 + (A - 1) * cs + tsa,
      -2 * (A - 1 + (A + 1) * cs),
      A + 1 + (A - 1) * cs - tsa
    );
  };

  DSP.highShelf = function (fs, f0, gainDb, S) {
    if (!gainDb) return null;
    S = S || 1;
    const A = Math.pow(10, gainDb / 40);
    const w = (2 * Math.PI * f0) / fs;
    const cs = Math.cos(w), sn = Math.sin(w);
    const alpha = (sn / 2) * Math.sqrt((A + 1 / A) * (1 / S - 1) + 2);
    const tsa = 2 * Math.sqrt(A) * alpha;
    return norm(
      A * (A + 1 + (A - 1) * cs + tsa),
      -2 * A * (A - 1 + (A + 1) * cs),
      A * (A + 1 + (A - 1) * cs - tsa),
      A + 1 - (A - 1) * cs + tsa,
      2 * (A - 1 - (A + 1) * cs),
      A + 1 - (A - 1) * cs - tsa
    );
  };

  /* 계수를 배열 신호에 적용 (Transposed Direct Form II) */
  DSP.applyBiquad = function (x, c, from, to) {
    if (!c) return;
    let z1 = 0, z2 = 0;
    const b0 = c.b0, b1 = c.b1, b2 = c.b2, a1 = c.a1, a2 = c.a2;
    const end = to === undefined ? x.length : to;
    for (let i = from || 0; i < end; i++) {
      const v = x[i];
      const y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b2 * v - a2 * y;
      x[i] = y;
    }
  };

  /* ── ITU-R BS.1770-4 K-weighting ─────────────────────────────────────── */
  DSP.kWeighting = function (fs) {
    // 1단: +4dB 하이셸프
    const G = 3.999843853973347, Q = 0.7071752369554196, fc = 1681.974450955533;
    const K = Math.tan((Math.PI * fc) / fs);
    const Vh = Math.pow(10, G / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    const s1 = {
      b0: (Vh + (Vb * K) / Q + K * K) / a0,
      b1: (2 * (K * K - Vh)) / a0,
      b2: (Vh - (Vb * K) / Q + K * K) / a0,
      a1: (2 * (K * K - 1)) / a0,
      a2: (1 - K / Q + K * K) / a0,
    };
    // 2단: RLB 하이패스
    const Q2 = 0.5003270373238773, fc2 = 38.13547087602444;
    const K2 = Math.tan((Math.PI * fc2) / fs);
    const a02 = 1 + K2 / Q2 + K2 * K2;
    const s2 = {
      b0: 1 / a02,
      b1: -2 / a02,
      b2: 1 / a02,
      a1: (2 * (K2 * K2 - 1)) / a02,
      a2: (1 - K2 / Q2 + K2 * K2) / a02,
    };
    return [s1, s2];
  };

  /* ── 음압(LUFS) 측정 ──────────────────────────────────────────────────
     400ms 블록 · 100ms 겹침 · 절대 게이트 -70 LUFS · 상대 게이트 -10 LU
     세그먼트(100ms) 제곱합을 쌓아 블록을 만듭니다.                          */
  DSP.measureLoudness = async function (channels, fs, hooks) {
    const n = channels[0].length;
    if (!n) return -Infinity;
    const kw = DSP.kWeighting(fs);
    const segLen = Math.max(1, Math.round(fs * 0.1));
    const nSeg = Math.max(1, Math.ceil(n / segLen));
    const seg = new Float64Array(nSeg);
    const tick = DSP.ticker(80);

    for (let ch = 0; ch < channels.length; ch++) {
      const x = channels[ch];
      let z1 = 0, z2 = 0, z3 = 0, z4 = 0;
      let acc = 0, cnt = 0, si = 0;
      for (let i = 0; i < n; i++) {
        const v = x[i];
        let y = kw[0].b0 * v + z1;
        z1 = kw[0].b1 * v - kw[0].a1 * y + z2;
        z2 = kw[0].b2 * v - kw[0].a2 * y;
        const w = kw[1].b0 * y + z3;
        z3 = kw[1].b1 * y - kw[1].a1 * w + z4;
        z4 = kw[1].b2 * y - kw[1].a2 * w;
        acc += w * w;
        if (++cnt === segLen) {
          seg[si] += acc;
          si++;
          acc = 0;
          cnt = 0;
        }
        if ((i & 0x3ffff) === 0) await tick();
      }
      if (cnt) seg[si] += acc;
      if (hooks && hooks.progress) hooks.progress((ch + 1) / channels.length * 0.5);
      await tick(true);
    }

    let blocks = [];
    if (nSeg < 4) {
      let e = 0;
      for (let j = 0; j < nSeg; j++) e += seg[j];
      e /= n;
      return e > 0 ? -0.691 + 10 * Math.log10(e) : -Infinity;
    }
    for (let j = 0; j + 4 <= nSeg; j++) {
      const e = (seg[j] + seg[j + 1] + seg[j + 2] + seg[j + 3]) / (4 * segLen);
      blocks.push(e);
    }
    const absGate = Math.pow(10, (-70 + 0.691) / 10);
    blocks = blocks.filter((e) => e > absGate);
    if (!blocks.length) return -Infinity;
    let sum = 0;
    for (let i = 0; i < blocks.length; i++) sum += blocks[i];
    const relGate = (sum / blocks.length) * 0.1; // -10 LU
    let sum2 = 0, cnt2 = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i] > relGate) { sum2 += blocks[i]; cnt2++; }
    }
    if (!cnt2) return -Infinity;
    return -0.691 + 10 * Math.log10(sum2 / cnt2);
  };

  /* ── 4배 오버샘플링(윈도우드 신크) 보간 ───────────────────────────────
     16탭 · 512분해능 계수표. 리샘플링과 트루피크 측정에 함께 씁니다.       */
  const TAPS = 32, PHASES = 512;
  const SINC = (function () {
    const tab = new Float32Array((PHASES + 1) * TAPS);
    for (let p = 0; p <= PHASES; p++) {
      const frac = p / PHASES;
      let sum = 0;
      for (let k = 0; k < TAPS; k++) {
        const t = frac + (TAPS / 2 - 1) - k;
        const s = Math.abs(t) < 1e-9 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        const w =
          0.42 -
          0.5 * Math.cos((2 * Math.PI * k) / (TAPS - 1)) +
          0.08 * Math.cos((4 * Math.PI * k) / (TAPS - 1));
        const h = s * w;
        tab[p * TAPS + k] = h;
        sum += h;
      }
      for (let k = 0; k < TAPS; k++) tab[p * TAPS + k] /= sum;
    }
    return tab;
  })();

  function sampleAt(x, base, frac) {
    const p = Math.max(0, Math.min(PHASES, Math.round(frac * PHASES)));
    const off = p * TAPS;
    const start = base - (TAPS / 2 - 1);
    const last = x.length - 1;
    let acc = 0;
    for (let k = 0; k < TAPS; k++) {
      let idx = start + k;
      if (idx < 0) idx = 0;
      else if (idx > last) idx = last;
      acc += SINC[off + k] * x[idx];
    }
    return acc;
  }

  DSP.sampleAt = sampleAt;

  /* ── 피크 / 트루피크 ────────────────────────────────────────────────── */
  DSP.samplePeak = function (channels) {
    let p = 0;
    for (let ch = 0; ch < channels.length; ch++) {
      const x = channels[ch];
      for (let i = 0; i < x.length; i++) {
        const v = x[i] < 0 ? -x[i] : x[i];
        if (v > p) p = v;
      }
    }
    return p;
  };

  DSP.truePeak = function (channels, hooks) {
    let peak = DSP.samplePeak(channels);
    if (!(peak > 0)) return 0;
    const thr = peak * 0.4;
    let tp = peak;
    for (let ch = 0; ch < channels.length; ch++) {
      const x = channels[ch];
      const n = x.length;
      for (let i = 1; i < n - 1; i++) {
        const v = x[i] < 0 ? -x[i] : x[i];
        if (v <= thr) continue;
        for (let q = 1; q <= 3; q++) {
          const y = sampleAt(x, i, q / 4);
          const a = y < 0 ? -y : y;
          if (a > tp) tp = a;
        }
      }
    }
    return tp;
  };

  /* ── 컴프레서 (스테레오 링크 · 소프트 니 · 피크 검출) ─────────────────── */
  DSP.compress = function (ch, fs, opt) {
    const threshold = opt.threshold;
    const ratio = Math.max(1.01, opt.ratio);
    const knee = opt.knee === undefined ? 6 : opt.knee;
    const makeupDb = opt.makeupDb || 0;
    const atk = Math.exp(-1 / (Math.max(0.0005, opt.attack || 0.01) * fs));
    const rel = Math.exp(-1 / (Math.max(0.005, opt.release || 0.15) * fs));
    const makeup = dbToLin(makeupDb);
    const slope = 1 - 1 / ratio;
    const L = ch[0], R = ch[1] || ch[0];
    let env = 1e-6;
    for (let i = 0; i < L.length; i++) {
      const al = L[i] < 0 ? -L[i] : L[i];
      const ar = R[i] < 0 ? -R[i] : R[i];
      const peak = al > ar ? al : ar;
      env = peak > env ? atk * env + (1 - atk) * peak : rel * env + (1 - rel) * peak;
      let gdb = 0;
      if (env > 1e-9) {
        const lv = 20 * Math.log10(env);
        const over = lv - threshold;
        if (over > knee / 2) gdb = -over * slope;
        else if (over > -knee / 2) {
          const t = over + knee / 2;
          gdb = (-slope * t * t) / (2 * knee);
        }
      }
      const g = dbToLin(gdb) * makeup;
      L[i] *= g;
      if (ch[1] && R !== L) R[i] *= g;
    }
  };

  /* ── 스테레오 폭 (미드/사이드) ──────────────────────────────────────── */
  DSP.stereoWidth = function (ch, width) {
    if (!ch[1] || width === 1) return;
    const L = ch[0], R = ch[1];
    for (let i = 0; i < L.length; i++) {
      const m = (L[i] + R[i]) * 0.5;
      const s = (L[i] - R[i]) * 0.5 * width;
      L[i] = m + s;
      R[i] = m - s;
    }
  };

  DSP.gain = function (ch, gainDb) {
    if (!gainDb) return;
    const g = dbToLin(gainDb);
    for (let c = 0; c < ch.length; c++) {
      const x = ch[c];
      for (let i = 0; i < x.length; i++) x[i] *= g;
    }
  };

  /* ── 트루피크 리미터 (룩어헤드 3ms · 브릭월) ───────────────────────────
     오버샘플 피크로 필요한 게인을 구하고, 룩어헤드 최소값 + 릴리즈 스무딩으로
     게인 엔벨로프를 만들어 겁니다. 마지막에 실측 트루피크가 상한을 넘으면
     전체 게인을 조금 더 내려 재확인합니다.                                  */
  DSP.limit = async function (ch, fs, ceilingDb, hooks) {
    // 표준 계측기(4배 오버샘플)와의 오차를 덮기 위해 0.2dB 안전 여유를 둡니다.
    const ceil = dbToLin(ceilingDb - 0.2);
    const n = ch[0].length;
    if (!n) return { truePeakDb: -Infinity, reductionDb: 0 };
    const L = ch[0], R = ch[1] || ch[0];
    const tick = DSP.ticker(80);

    let sp = 0;
    for (let i = 0; i < n; i++) {
      const a = L[i] < 0 ? -L[i] : L[i];
      const b = R[i] < 0 ? -R[i] : R[i];
      const p = a > b ? a : b;
      if (p > sp) sp = p;
    }
    const thr = sp * 0.4;
    const need = new Float32Array(n).fill(1);
    let minGain = 1;
    for (let i = 1; i < n - 1; i++) {
      let p = (L[i] < 0 ? -L[i] : L[i]);
      const r = (R[i] < 0 ? -R[i] : R[i]);
      if (r > p) p = r;
      if (p > thr) {
        for (let q = 1; q <= 3; q++) {
          const yl = sampleAt(L, i, q / 4);
          const yr = ch[1] ? sampleAt(R, i, q / 4) : yl;
          const al = yl < 0 ? -yl : yl;
          const ar = yr < 0 ? -yr : yr;
          const a = al > ar ? al : ar;
          if (a > p) p = a;
        }
      }
      if (p > ceil) {
        need[i] = ceil / p;
        if (need[i] < minGain) minGain = need[i];
      }
    }
    if (minGain >= 0.999999) {
      return { truePeakDb: linToDb(DSP.truePeak(ch)), reductionDb: 0 };
    }

    // 룩어헤드 창 최소값 (단조 큐 · 창 크기 la+1)
    const la = Math.max(1, Math.round(0.003 * fs));
    const env = new Float32Array(n);
    const dq = new Int32Array(n);
    let head = 0, tail = 0, next = 0;
    const rel = 1 - Math.exp(-1 / (0.12 * fs));
    let g = 1;
    let minEnv = 1;
    for (let i = 0; i < n; i++) {
      const upto = Math.min(n - 1, i + la);
      while (next <= upto) {
        while (tail > head && need[dq[tail - 1]] >= need[next]) tail--;
        dq[tail++] = next;
        next++;
      }
      while (dq[head] < i) head++;
      const target = need[dq[head]];
      // 내려갈 때는 룩어헤드가 만든 경사로를 그대로 따라가고(피크 보장),
      // 올라올 때만 릴리즈로 천천히 풀어 줍니다.
      g = target < g ? target : g + (target - g) * rel;
      env[i] = g;
      if (g < minEnv) minEnv = g;
      if ((i & 0x3ffff) === 0) await tick();
    }

    for (let i = 0; i < n; i++) {
      L[i] *= env[i];
      if (ch[1] && R !== L) R[i] *= env[i];
    }
    await tick(true);

    // 실측 확인 후 초과분만큼 전체 스케일
    let tp = DSP.truePeak(ch);
    let rounds = 0;
    while (tp > ceil * 1.004 && rounds < 3) {
      const s = (ceil / tp) * 0.999;
      for (let c = 0; c < ch.length; c++) {
        const x = ch[c];
        for (let i = 0; i < x.length; i++) x[i] *= s;
      }
      tp = DSP.truePeak(ch);
      rounds++;
    }
    const reduction = linToDb(minEnv);
    return { truePeakDb: linToDb(tp), reductionDb: reduction };
  };

  /* ── 고품질 리샘플링 (16탭 윈도우드 신크) ───────────────────────────── */
  DSP.resample = async function (channels, from, to, hooks) {
    if (from === to) return channels.map((a) => a.slice());
    const nOut = Math.max(1, Math.round((channels[0].length * to) / from));
    const step = from / to;
    const out = channels.map(() => new Float32Array(nOut));
    const tick = DSP.ticker(80);
    for (let c = 0; c < channels.length; c++) {
      const x = channels[c];
      const y = out[c];
      for (let i = 0; i < nOut; i++) {
        const pos = i * step;
        const b = Math.floor(pos);
        y[i] = sampleAt(x, b, pos - b);
        if ((i & 0x3ffff) === 0) await tick();
      }
      if (hooks && hooks.progress) hooks.progress((c + 1) / channels.length);
      await tick(true);
    }
    return out;
  };

  /* ── 파형 봉우리 (그리기용 · 버킷별 최소/최대) ──────────────────────── */
  DSP.peakEnvelope = function (channels, buckets) {
    const n = channels[0].length;
    const min = new Float32Array(buckets);
    const max = new Float32Array(buckets);
    if (!n) return { min, max };
    const per = n / buckets;
    for (let b = 0; b < buckets; b++) {
      const s = Math.floor(b * per);
      const e = Math.min(n, Math.max(s + 1, Math.floor((b + 1) * per)));
      let lo = 1, hi = -1;
      for (let c = 0; c < channels.length; c++) {
        const x = channels[c];
        for (let i = s; i < e; i += 1) {
          const v = x[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (hi < lo) { lo = 0; hi = 0; }
      min[b] = lo;
      max[b] = hi;
    }
    return { min, max };
  };

  /* ── WAV 인코딩 (PCM 16/24bit · TPDF 디더) ──────────────────────────── */
  DSP.encodeWav = function (channels, fs, bitDepth, dither) {
    const ch = channels.length;
    const n = channels[0].length;
    const bytes = bitDepth / 8;
    const blockAlign = ch * bytes;
    const dataSize = n * blockAlign;
    const buf = new ArrayBuffer(44 + dataSize);
    const dv = new DataView(buf);
    const wstr = (off, s) => {
      for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
    };
    wstr(0, 'RIFF');
    dv.setUint32(4, 36 + dataSize, true);
    wstr(8, 'WAVE');
    wstr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);            // PCM
    dv.setUint16(22, ch, true);
    dv.setUint32(24, fs, true);
    dv.setUint32(28, fs * blockAlign, true);
    dv.setUint16(32, blockAlign, true);
    dv.setUint16(34, bitDepth, true);
    wstr(36, 'data');
    dv.setUint32(40, dataSize, true);

    const useDither = !!dither;
    const scale = bitDepth === 16 ? 32768 : 8388608;
    const maxV = bitDepth === 16 ? 32767 : 8388607;
    const minV = bitDepth === 16 ? -32768 : -8388608;
    const lsb = 1; // 정수 1 LSB
    let off = 44;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < ch; c++) {
        let v = channels[c][i] * scale;
        if (useDither) v += (Math.random() + Math.random() - 1) * lsb;
        let q = Math.round(v);
        if (q > maxV) q = maxV;
        if (q < minV) q = minV;
        if (bitDepth === 16) {
          dv.setInt16(off, q, true);
          off += 2;
        } else {
          dv.setUint8(off, q & 0xff);
          dv.setUint8(off + 1, (q >> 8) & 0xff);
          dv.setUint8(off + 2, (q >> 16) & 0xff);
          off += 3;
        }
      }
    }
    return buf;
  };

  /* ── 종합 측정 ──────────────────────────────────────────────────────── */
  DSP.measure = async function (channels, fs) {
    const lufs = await DSP.measureLoudness(channels, fs);
    const peak = DSP.samplePeak(channels);
    const tp = DSP.truePeak(channels);
    return {
      lufs,
      peakDb: linToDb(peak),
      truePeakDb: linToDb(tp),
    };
  };

  global.DSP = DSP;
})(window);
