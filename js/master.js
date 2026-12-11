/* =========================================================================
   master.js — 유통 기준 프리셋과 마스터링 체인
   EQ → 컴프레서 → 스테레오 폭 → 게인 → 트루피크 리미터 → 음압 정규화
   ========================================================================= */
(function (global) {
  'use strict';

  const M = {};

  /* 프리셋 — 목표 음압(LUFS) · 리미터 상한(dBTP) · 톤/다이내믹스 값 */
  M.PRESETS = {
    kr: {
      label: '국내 음원 유통 표준',
      sub: '멜론 · 벅스 제출용',
      note: '국내 음원 사이트에 올릴 때 가장 무난한 음압. 또렷한 중고역과 단단한 저역.',
      targetLufs: -10.0,
      ceiling: -1.0,
      eq: { low: 0.8, lowMid: 0, mid: 0, high: 0.6, air: 1.2 },
      comp: 35,
      compThreshold: -18,
      width: 108,
    },
    global: {
      label: '글로벌 스트리밍 · 유튜브',
      sub: 'YouTube · Spotify 기준',
      note: '유튜브·해외 스트리밍이 재생할 때 자동으로 맞추는 음압. 여유 있는 다이내믹스.',
      targetLufs: -14.0,
      ceiling: -1.0,
      eq: { low: 0.3, lowMid: 0, mid: 0, high: 0.4, air: 0.8 },
      comp: 20,
      compThreshold: -20,
      width: 100,
    },
    ballad: {
      label: '발라드 · 어쿠스틱',
      sub: '보컬 중심 · 부드럽게',
      note: '보컬과 어쿠스틱 악기 숨결을 살리는 설정. 과한 압축을 줄였습니다.',
      targetLufs: -13.0,
      ceiling: -1.0,
      eq: { low: 0.5, lowMid: -0.6, mid: 0.3, high: 0.5, air: 0.9 },
      comp: 22,
      compThreshold: -22,
      width: 103,
    },
    dance: {
      label: '트로트 · 댄스',
      sub: '힘 있고 앞으로',
      note: '트로트·댄스처럼 힘 있게 들려야 하는 곡. 저역과 고역을 올리고 폭을 넓혔습니다.',
      targetLufs: -9.0,
      ceiling: -1.0,
      eq: { low: 1.5, lowMid: -1.0, mid: 0.8, high: 1.0, air: 1.5 },
      comp: 55,
      compThreshold: -16,
      width: 118,
    },
  };

  M.PRESET_ORDER = ['kr', 'global', 'ballad', 'dance'];

  M.defaults = function (key) {
    const p = M.PRESETS[key || 'kr'];
    return {
      preset: key || 'kr',
      targetLufs: p.targetLufs,
      ceiling: p.ceiling,
      eq: Object.assign({}, p.eq),
      comp: p.comp,
      compThreshold: p.compThreshold,
      width: p.width,
    };
  };

  M.applyPreset = function (params, key) {
    const p = M.PRESETS[key];
    if (!p) return params;
    params.preset = key;
    params.targetLufs = p.targetLufs;
    params.ceiling = p.ceiling;
    params.eq = Object.assign({}, p.eq);
    params.comp = p.comp;
    params.compThreshold = p.compThreshold;
    params.width = p.width;
    return params;
  };

  M.matchesPreset = function (params, key) {
    const p = M.PRESETS[key];
    if (!p) return false;
    return (
      Math.abs(params.targetLufs - p.targetLufs) < 0.01 &&
      Math.abs(params.ceiling - p.ceiling) < 0.01 &&
      Math.abs(params.comp - p.comp) < 0.01 &&
      Math.abs(params.compThreshold - p.compThreshold) < 0.01 &&
      Math.abs(params.width - p.width) < 0.01 &&
      Math.abs(params.eq.low - p.eq.low) < 0.01 &&
      Math.abs(params.eq.lowMid - p.eq.lowMid) < 0.01 &&
      Math.abs(params.eq.mid - p.eq.mid) < 0.01 &&
      Math.abs(params.eq.high - p.eq.high) < 0.01 &&
      Math.abs(params.eq.air - p.eq.air) < 0.01
    );
  };

  M.currentPreset = function (params) {
    for (const k of M.PRESET_ORDER) if (M.matchesPreset(params, k)) return k;
    return 'custom';
  };

  const BANDS = [
    { key: 'low', label: '저음', freq: 90, type: 'low', q: 0.7 },
    { key: 'lowMid', label: '저중음', freq: 260, type: 'peak', q: 1.0 },
    { key: 'mid', label: '중음', freq: 1200, type: 'peak', q: 0.9 },
    { key: 'high', label: '고음', freq: 6000, type: 'high', q: 0.7 },
    { key: 'air', label: '에어', freq: 12000, type: 'high', q: 0.7 },
  ];
  M.BANDS = BANDS;

  M.compRatio = function (amount) {
    return 1.2 + (Math.max(0, Math.min(100, amount)) / 100) * 6.8;
  };

  /* 톤(5밴드 EQ) 적용 */
  M.applyEq = function (ch, fs, eq) {
    for (const band of BANDS) {
      const g = eq[band.key] || 0;
      if (!g) continue;
      const c =
        band.type === 'low' ? DSP.lowShelf(fs, band.freq, g, 1) :
        band.type === 'high' ? DSP.highShelf(fs, band.freq, g, 1) :
        DSP.peaking(fs, band.freq, band.q, g);
      for (let i = 0; i < ch.length; i++) DSP.applyBiquad(ch[i], c);
    }
  };

  /* EQ → 컴프레서 → 스테레오 폭까지 (게인·리미터 앞 단계) */
  M.prepare = function (src, fs, params) {
    const ch = [src[0].slice(), (src[1] || src[0]).slice()];
    M.applyEq(ch, fs, params.eq);

    if (params.comp > 0) {
      const ratio = M.compRatio(params.comp);
      const makeupDb = -params.compThreshold * (1 - 1 / ratio) * 0.45;
      DSP.compress(ch, fs, {
        threshold: params.compThreshold,
        ratio,
        attack: 0.012,
        release: 0.16,
        knee: 6,
        makeupDb,
      });
    }

    if (params.width !== 100) DSP.stereoWidth(ch, params.width / 100);
    return ch;
  };

  /* 준비된 신호에 게인 → 트루피크 리미터 → 실측 */
  M.finish = async function (base, fs, params, gainDb, hooks) {
    hooks = hooks || {};
    const ch = [base[0].slice(), (base[1] || base[0]).slice()];
    DSP.gain(ch, gainDb || 0);
    if (hooks.stage) hooks.stage('limit');
    const lim = await DSP.limit(ch, fs, params.ceiling, hooks);
    return { channels: ch, reductionDb: lim.reductionDb, truePeakDb: lim.truePeakDb };
  };

  /* 한 번 렌더: EQ → 컴프 → 폭 → 게인 → 리미터 */
  M.renderOnce = async function (src, fs, params, gainDb, hooks) {
    hooks = hooks || {};
    if (hooks.stage) hooks.stage('eq');
    const base = M.prepare(src, fs, params);
    if (hooks.stage) hooks.stage('width');
    return M.finish(base, fs, params, gainDb, hooks);
  };

  /* 음압 정규화까지 포함한 마스터링.
     opts: { maxPasses, keepChannels, buckets, onProgress(stage, ratio) } */
  M.master = async function (src, fs, params, opts) {
    opts = opts || {};
    const maxPasses = opts.maxPasses || 3;
    const onProgress = opts.onProgress || function () {};
    let gainDb = opts.startGainDb || 0;
    let best = null;
    let bestErr = Infinity;
    let unreachable = false;
    let prevGain = null;
    let prevLufs = null;

    // 앞 단계(EQ·컴프·폭)는 패스마다 같으므로 한 번만 계산해 두고 재사용합니다.
    onProgress('stage', 0, 'eq');
    const base = M.prepare(src, fs, params);

    for (let pass = 0; pass < maxPasses; pass++) {
      const usedGain = gainDb;
      onProgress('render', pass / maxPasses);
      const out = await M.finish(base, fs, params, usedGain, {
        stage: (s) => onProgress('stage', 0, s),
        progress: (r) => onProgress('inner', (pass + r) / maxPasses),
      });
      onProgress('measure', (pass + 0.6) / maxPasses);
      const lufs = await DSP.measureLoudness(out.channels, fs);
      const tpDb = DSP.linToDb(DSP.truePeak(out.channels));
      const err = params.targetLufs - lufs;

      if (Math.abs(err) < Math.abs(bestErr)) {
        best = { channels: out.channels, lufs, truePeakDb: tpDb, gainDb: usedGain, reductionDb: out.reductionDb };
        bestErr = err;
      }
      onProgress('render', (pass + 1) / maxPasses);

      if (Math.abs(err) <= 0.12) break;
      if (pass === maxPasses - 1) break;

      // 리미터가 눌리는 구간에서는 게인을 올려도 음압이 덜 오른다.
      // 앞선 패스에서 실제로 오른 만큼(기울기)을 재서 보정량을 키운다.
      let slope = 1;
      if (prevLufs !== null && Math.abs(usedGain - prevGain) > 0.3) {
        const d = (lufs - prevLufs) / (usedGain - prevGain);
        if (d > 0.05) slope = Math.min(1, d);
      }
      gainDb = usedGain + Math.max(-12, Math.min(12, err / Math.max(0.28, slope)));
      if (gainDb > 24) { gainDb = 24; unreachable = true; }
      if (gainDb < -24) gainDb = -24;
      prevGain = usedGain;
      prevLufs = lufs;
    }

    if (Math.abs(bestErr) > 0.5) unreachable = true;

    /* 마무리 다듬기 — 이미 처리된 결과에 게인만 더하고 리미터·측정을 다시 해
       목표 음압에 0.2 LU 안으로 붙입니다. (전체 체인을 다시 돌리는 것보다 빠름) */
    let trims = opts.trims === undefined ? 2 : opts.trims;
    for (let t = 0; t < trims && Math.abs(bestErr) > 0.15; t++) {
      const ch = [best.channels[0].slice(), (best.channels[1] || best.channels[0]).slice()];
      DSP.gain(ch, Math.max(-6, Math.min(6, bestErr)));
      await DSP.limit(ch, fs, params.ceiling, {});
      const lufs2 = await DSP.measureLoudness(ch, fs);
      const err2 = params.targetLufs - lufs2;
      if (Math.abs(err2) < Math.abs(bestErr)) {
        best = { channels: ch, lufs: lufs2, truePeakDb: DSP.linToDb(DSP.truePeak(ch)), gainDb: best.gainDb, reductionDb: best.reductionDb };
        bestErr = err2;
      } else break;
    }
    unreachable = Math.abs(bestErr) > 0.5;
    const result = {
      lufs: best.lufs,
      truePeakDb: best.truePeakDb,
      gainDb: best.gainDb,
      reductionDb: best.reductionDb,
      errorLu: bestErr,
      unreachable,
    };
    if (opts.buckets) {
      result.peaks = DSP.peakEnvelope(best.channels, opts.buckets);
    }
    if (opts.keepChannels) {
      result.channels = best.channels;
    }
    return result;
  };

  global.Master = M;
})(window);
