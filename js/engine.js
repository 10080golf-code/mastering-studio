/* =========================================================================
   engine.js — 실시간 재생 · A/B 즉시 비교 · 음량 매칭 · 순간 음압 미터
   같은 원본 버퍼를 두 갈래(원본 / 마스터)로 동시에 재생하고,
   버튼 한 번에 게인만 바꿔 끊김 없이 전환합니다.
   ========================================================================= */
(function (global) {
  'use strict';

  class MasteringEngine {
    constructor() {
      this.ctx = null;
      this.buffer = null;
      this.playing = false;
      this.offset = 0;
      this.startedAt = 0;
      this.ab = 'A';
      this.match = true;
      this.matchDb = 0;
      this.sources = [];
      this.gen = 0;
      this.onEnd = null;
      this.params = Master.defaults('kr');
      this._meterBuf = null;
      this._meterRing = [];
      this._lastMeter = 0;
    }

    ensureCtx() {
      if (!this.ctx) {
        const AC = global.AudioContext || global.webkitAudioContext;
        this.ctx = new AC({ latencyHint: 'interactive' });
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    }

    get duration() {
      return this.buffer ? this.buffer.duration : 0;
    }

    /* rate 를 주면 그 샘플레이트로 원음 그대로 디코딩합니다
       (브라우저 기본 디코딩은 기기 출력 샘플레이트로 바꿔 버립니다) */
    async decode(data, rate) {
      const ctx = this.ensureCtx();
      let buf;
      if (rate && Math.abs(rate - ctx.sampleRate) > 1) {
        const OC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        try {
          const off = new OC(2, 1, rate);
          buf = await off.decodeAudioData(data.slice(0));
        } catch (e) {
          buf = await ctx.decodeAudioData(data.slice(0));
        }
      } else {
        buf = await ctx.decodeAudioData(data.slice(0));
      }
      this.buffer = buf;
      this.build();
      this.offset = 0;
      return buf;
    }

    /* 채널 2개(스테레오)로 맞춘 PCM 사본 */
    channels() {
      const b = this.buffer;
      const L = Float32Array.from(b.getChannelData(0));
      const R = b.numberOfChannels > 1 ? Float32Array.from(b.getChannelData(1)) : L.slice();
      return [L, R];
    }

    build() {
      const ctx = this.ctx;
      this.teardown();

      this.dryIn = ctx.createGain();
      this.wetIn = ctx.createGain();
      this.dryGain = ctx.createGain();
      this.wetGain = ctx.createGain();
      this.masterOut = ctx.createGain();

      /* ── 원본 경로 ── */
      this.dryIn.connect(this.dryGain).connect(this.masterOut);

      /* ── 마스터 경로: EQ 5밴드 ── */
      const bands = Master.BANDS;
      this.eqNodes = bands.map((b) => {
        const f = ctx.createBiquadFilter();
        f.type = b.type === 'low' ? 'lowshelf' : b.type === 'high' ? 'highshelf' : 'peaking';
        f.frequency.value = b.freq;
        f.Q.value = b.q;
        f.gain.value = 0;
        return f;
      });
      let node = this.wetIn;
      for (const f of this.eqNodes) node = node.connect(f);

      /* 컴프레서 */
      this.comp = ctx.createDynamicsCompressor();
      this.comp.attack.value = 0.012;
      this.comp.release.value = 0.16;
      this.comp.knee.value = 6;
      this.comp.ratio.value = 3;
      this.comp.threshold.value = -18;
      node = node.connect(this.comp);

      this.compMakeup = ctx.createGain();
      node = node.connect(this.compMakeup);

      /* 미드/사이드 스테레오 폭 */
      const split = ctx.createChannelSplitter(2);
      node.connect(split);

      const gLL = ctx.createGain(); gLL.gain.value = 0.5;
      const gRL = ctx.createGain(); gRL.gain.value = 0.5;
      const gLR = ctx.createGain(); gLR.gain.value = 0.5;
      const gRR = ctx.createGain(); gRR.gain.value = -0.5;
      const mid = ctx.createGain();
      const side = ctx.createGain();
      split.connect(gLL, 0); gLL.connect(mid);
      split.connect(gRL, 1); gRL.connect(mid);
      split.connect(gLR, 0); gLR.connect(side);
      split.connect(gRR, 1); gRR.connect(side);

      this.sideWidth = ctx.createGain();
      this.sideWidth.gain.value = 1;
      side.connect(this.sideWidth);

      const merger = ctx.createChannelMerger(2);
      const invSide = ctx.createGain(); invSide.gain.value = -1;
      mid.connect(merger, 0, 0);
      this.sideWidth.connect(merger, 0, 0);
      mid.connect(merger, 0, 1);
      this.sideWidth.connect(invSide);
      invSide.connect(merger, 0, 1);

      /* 리미터 + 안전 클리퍼 */
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.001;
      this.limiter.release.value = 0.06;
      this.clipper = ctx.createWaveShaper();
      this.clipper.curve = this._clipCurve(-1);

      node = merger.connect(this.limiter);
      node = node.connect(this.clipper);
      node.connect(this.wetGain);
      this.wetGain.connect(this.masterOut);

      this.monitor = ctx.createGain();
      this.masterOut.connect(this.monitor);
      this.monitor.connect(ctx.destination);

      /* 미터용 K-weighting 탭 */
      const msplit = ctx.createChannelSplitter(2);
      this.masterOut.connect(msplit);
      this.meterNodes = [];
      this.analysers = [];
      for (let c = 0; c < 2; c++) {
        const hs = ctx.createBiquadFilter();
        hs.type = 'highshelf';
        hs.frequency.value = 1681.97;
        hs.gain.value = 4;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 38.14;
        hp.Q.value = 0.5;
        const an = ctx.createAnalyser();
        an.fftSize = 4096;
        an.smoothingTimeConstant = 0;
        msplit.connect(hs, c);
        hs.connect(hp).connect(an);
        this.meterNodes.push(hs, hp);
        this.analysers.push(an);
      }

      this.setParams(this.params, true);
      this.dryGain.gain.value = this.ab === 'A' ? 1 : 0;
      this.wetGain.gain.value = this.ab === 'B' ? 1 : 0;
    }

    _clipCurve(ceilingDb) {
      const ceil = DSP.dbToLin(ceilingDb);
      const n = 4096;
      const t = ceil * 0.7;
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = -1.6 + (3.2 * i) / (n - 1);
        const a = Math.abs(x);
        let y;
        if (a <= t) y = x;
        else {
          const over = (a - t) / (ceil - t);
          y = Math.sign(x) * (t + (ceil - t) * Math.tanh(over));
        }
        curve[i] = Math.max(-ceil, Math.min(ceil, y));
      }
      return curve;
    }

    setParams(p, immediate) {
      this.params = p;
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      const tau = immediate ? 0.001 : 0.02;
      const set = (param, v) => { param.setTargetAtTime(v, t, tau); };

      const keys = ['low', 'lowMid', 'mid', 'high', 'air'];
      this.eqNodes.forEach((f, i) => set(f.gain, p.eq[keys[i]] || 0));

      const ratio = Master.compRatio(p.comp);
      set(this.comp.threshold, p.compThreshold);
      set(this.comp.ratio, ratio);
      const makeupDb = p.comp > 0 ? -p.compThreshold * (1 - 1 / ratio) * 0.45 : 0;
      set(this.compMakeup.gain, DSP.dbToLin(makeupDb));
      set(this.sideWidth.gain, p.width / 100);

      set(this.limiter.threshold, p.ceiling);
      this.clipper.curve = this._clipCurve(p.ceiling);

      this.applyAB(true);
    }

    setAB(ab) {
      this.ab = ab;
      this.applyAB(false);
    }

    setMatch(on) {
      this.match = !!on;
      this.applyAB(false);
    }

    /* 원본과 마스터의 음압 차이를 보정 (음량 매칭) */
    setMatchDb(db) {
      this.matchDb = isFinite(db) ? db : 0;
      this.applyAB(false);
    }

    applyAB(immediate) {
      if (!this.ctx) return;
      if (this.ctx.state !== 'running') this.ctx.resume();
      const t = this.ctx.currentTime;
      const tau = immediate ? 0.001 : 0.012;
      const bLevel = this.match ? DSP.dbToLin(this.matchDb) : 1;
      this.dryGain.gain.setTargetAtTime(this.ab === 'A' ? 1 : 0, t, tau);
      this.wetGain.gain.setTargetAtTime(this.ab === 'B' ? bLevel : 0, t, tau);
    }

    position() {
      if (!this.playing) return this.offset;
      const p = this.offset + (this.ctx.currentTime - this.startedAt);
      return Math.max(0, Math.min(this.duration, p));
    }

    play(from) {
      if (!this.buffer) return;
      const ctx = this.ensureCtx();
      if (ctx.state !== 'running') ctx.resume();
      this.stopSources();
      const d = this.duration;
      let off = from === undefined ? this.offset : from;
      if (off >= d - 0.02) off = 0;
      off = Math.max(0, Math.min(off, d - 0.02));

      const gen = ++this.gen;
      const when = ctx.currentTime + 0.04;
      const mk = (dest) => {
        const s = ctx.createBufferSource();
        s.buffer = this.buffer;
        s.connect(dest);
        s.onended = () => {
          if (gen === this.gen && this.playing) {
            this.playing = false;
            this.offset = this.duration;
            if (this.onEnd) this.onEnd();
          }
        };
        s.start(when, off);
        return s;
      };
      this.sources = [mk(this.dryIn), mk(this.wetIn)];
      this.startedAt = when;
      this.offset = off;
      this.playing = true;
      this.applyAB(true);
    }

    stopSources() {
      for (const s of this.sources) {
        try { s.onended = null; s.stop(); } catch (e) { /* 이미 끝남 */ }
      }
      this.sources = [];
    }

    pause() {
      if (!this.playing) return;
      const pos = this.position();
      this.stopSources();
      this.playing = false;
      this.offset = Math.max(0, Math.min(pos, this.duration));
    }

    seek(t) {
      const was = this.playing;
      if (was) { this.pause(); this.offset = t; this.play(t); }
      else this.offset = Math.max(0, Math.min(t, this.duration));
    }

    teardown() {
      this.stopSources();
      this.playing = false;
      if (this.masterOut) {
        try { this.masterOut.disconnect(); } catch (e) { /* 무시 */ }
      }
    }

    /* 순간 음압(약 400ms 창 · K-weighting) */
    readMomentary(now) {
      if (!this.analysers) return -Infinity;
      if (now && now - this._lastMeter < 70) return this._lastLufs;
      this._lastMeter = now || 0;
      const n = this.analysers[0].fftSize;
      if (!this._meterBuf) this._meterBuf = [new Float32Array(n), new Float32Array(n)];
      let sum = 0;
      for (let c = 0; c < 2; c++) {
        this.analysers[c].getFloatTimeDomainData(this._meterBuf[c]);
        const b = this._meterBuf[c];
        for (let i = 0; i < n; i++) sum += b[i] * b[i];
      }
      const ms = sum / n;
      this._meterRing.push(ms);
      if (this._meterRing.length > 4) this._meterRing.shift();
      let avg = 0;
      for (const v of this._meterRing) avg += v;
      avg /= this._meterRing.length;
      this._lastLufs = avg > 1e-12 ? -0.691 + 10 * Math.log10(avg) : -Infinity;
      return this._lastLufs;
    }

    resetMeter() {
      this._meterRing = [];
      this._lastLufs = -Infinity;
    }
  }

  global.MasteringEngine = MasteringEngine;
})(window);
