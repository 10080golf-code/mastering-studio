#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""마스터링 스튜디오 시험용 음원 만들기.

실제 곡 대신 화음·베이스·드럼·멜로디가 섞인 20초짜리 신호를 만듭니다.
(유통사에 올릴 음원이 아니라, 리미터·음압 계산이 실제 음악처럼 돌아가는지
 확인하기 위한 합성 시험 음원입니다.)

    python3 work_mastering_web/test/make_fixture.py
"""
import pathlib
import wave

import numpy as np

SR = 44100
DUR = 20.0
OUT = pathlib.Path(__file__).parent / "fixtures" / "mastering_demo_20s.wav"

rng = np.random.default_rng(20261205)
n = int(SR * DUR)
t = np.arange(n) / SR


def env_ad(nsamp, attack, decay):
    a = max(1, int(attack * SR))
    d = max(1, int(decay * SR))
    e = np.zeros(nsamp)
    a = min(a, nsamp)
    e[:a] = np.linspace(0, 1, a) ** 0.7
    if a < nsamp:
        k = np.arange(nsamp - a)
        e[a:] = np.exp(-k / d)
    return e


def add(buf, sig, at, pan=0.0, gain=1.0):
    s = int(at * SR)
    if s >= n:
        return
    e = min(n, s + len(sig))
    seg = sig[: e - s] * gain
    buf[0, s:e] += seg * (0.5 - pan * 0.35)
    buf[1, s:e] += seg * (0.5 + pan * 0.35)


# ── 화음 진행 (Am - F - C - G), 2.5초씩 두 바퀴 ─────────────────────────
chords = [
    (220.00, [1, 1.189, 1.498], 110.0),   # Am
    (174.61, [1, 1.260, 1.498], 87.31),   # F
    (261.63, [1, 1.260, 1.498], 130.81),  # C
    (196.00, [1, 1.260, 1.498], 98.0),    # G
]
buf = np.zeros((2, n))
for rep in range(2):
    for i, (root, ratios, bass) in enumerate(chords):
        start = rep * 10 + i * 2.5
        ns = int(2.6 * SR)
        tt = np.arange(ns) / SR
        e = env_ad(ns, 0.35, 1.6)
        pad = np.zeros(ns)
        for k, r in enumerate(ratios):
            det = 1 + (0.0015 if k == 1 else 0)
            pad += (0.5 / (k + 1)) * np.sin(2 * np.pi * root * r * det * tt + k)
            pad += (0.28 / (k + 1)) * np.sin(2 * np.pi * root * r * 2.002 * tt)
        pad *= e
        add(buf, pad, start, pan=-0.25, gain=0.16)
        add(buf, np.roll(pad, 90), start, pan=0.25, gain=0.12)

        # 베이스: 2분음표 두 번
        for b in range(2):
            nsb = int(1.2 * SR)
            tb = np.arange(nsb) / SR
            be = np.exp(-tb / 0.9) * (1 - np.exp(-tb / 0.01))
            bass_sig = (np.sin(2 * np.pi * bass * tb) + 0.35 * np.sin(2 * np.pi * bass * 2 * tb)) * be
            add(buf, bass_sig, start + b * 1.25, pan=0, gain=0.30)

# ── 드럼 ────────────────────────────────────────────────────────────────
for beat in np.arange(0, DUR - 0.05, 0.5):
    # 킥
    nsk = int(0.32 * SR)
    tk = np.arange(nsk) / SR
    f = 118 * np.exp(-tk / 0.045) + 47
    kick = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tk / 0.16)
    add(buf, kick, beat, gain=0.55)
    # 하이햇
    nsh = int(0.06 * SR)
    hat = rng.standard_normal(nsh) * np.exp(-np.arange(nsh) / (0.012 * SR))
    hat = np.diff(np.concatenate([[0], hat]))  # 고역 강조
    add(buf, hat, beat + 0.25, pan=0.35, gain=0.10)
    add(buf, hat * 0.55, beat, pan=-0.35, gain=0.06)
    # 스네어 (2·4박)
    idx = int(round(beat / 0.5))
    if idx % 4 in (1, 3):
        nss = int(0.22 * SR)
        sn = rng.standard_normal(nss) * np.exp(-np.arange(nss) / (0.06 * SR))
        sn = np.convolve(sn, [0.5, 0.35, -0.15], mode="same")
        add(buf, sn, beat, pan=0.1, gain=0.22)

# ── 멜로디 (펜타토닉) ───────────────────────────────────────────────────
scale = [0, 3, 5, 7, 10, 12, 10, 7]
for i, step in enumerate(range(int(DUR / 0.5))):
    if i % 4 == 3:
        continue
    deg = scale[i % len(scale)]
    freq = 440 * 2 ** (deg / 12) * (0.5 if i % 8 >= 4 else 1)
    nsm = int(0.46 * SR)
    tm = np.arange(nsm) / SR
    vib = 1 + 0.004 * np.sin(2 * np.pi * 5.2 * tm)
    sig = np.sin(2 * np.pi * freq * vib * tm) + 0.25 * np.sin(2 * np.pi * freq * 2 * vib * tm)
    sig *= env_ad(nsm, 0.02, 0.18)
    add(buf, sig, i * 0.5, pan=0.18 * np.sin(i), gain=0.14)

# ── 짧은 딜레이로 공간감 ────────────────────────────────────────────────
d = int(0.13 * SR)
wet = buf.copy()
wet[:, d:] = buf[:, :-d] * 0.24
wet[:, 2 * d:] += buf[:, :-2 * d] * 0.12
buf = buf + wet * 0.5

# ── 정규화 (-3 dBFS) → 16bit ────────────────────────────────────────────
buf /= np.max(np.abs(buf)) / 10 ** (-3 / 20)
pcm = np.clip(buf.T * 32767, -32768, 32767).astype("<i2")

OUT.parent.mkdir(parents=True, exist_ok=True)
with wave.open(str(OUT), "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())

data = pcm.astype(np.float64) / 32768
print(f"저장: {OUT}")
print(f"  길이 {DUR}s · {SR}Hz · 스테레오 · {OUT.stat().st_size/1024/1024:.2f}MB")
print(f"  피크 {20*np.log10(np.max(np.abs(data))):.2f} dBFS")
