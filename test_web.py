#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
마스터링 스튜디오 · 동작 점검 (Playwright)
--------------------------------------------
정적 파일만으로 (서버·업로드 없이) 다음이 실제로 도는지 확인합니다.

  1. 페이지 로드 · 콘솔 오류 0건 · 빈 화면 안내
  2. WAV 음원 불러오기 → 길이·샘플레이트·채널·피크·음압(LUFS) 표시
  3. 유통 기준 프리셋 적용 → 목표 음압으로 실제 정규화되는지
  4. EQ 조절 · A/B 즉시 전환 · 음량 매칭 · 타임라인 탐색
  5. 44.1kHz/16-bit · 48kHz/24-bit WAV 내보내기 → RIFF 헤더·피크·음압 검증
  6. 모바일 390px · 360px 레이아웃 (가로 넘침 없음)

    LD_LIBRARY_PATH=/workspace/.libs python3 work_mastering_web/test_web.py

결과 스크린샷과 내려받은 WAV는 work_mastering_web/shots/ 에 저장됩니다.
"""
import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

import http.server
import pathlib
import socketserver
import threading
import traceback
import wave

import numpy as np
from scipy import signal as sg
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).parent
PORT = 8896
SHOTS = ROOT / "shots"
SHOTS.mkdir(exist_ok=True)
URL = f"http://127.0.0.1:{PORT}/index.html"
FIXTURE = ROOT / "test" / "fixtures" / "mastering_demo_20s.wav"
MP3 = pathlib.Path("/workspace/attachments/2026-12-04/_강릉-da5e2d040f8b4087b6d9642b79991c66.mp3")

results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("[PASS] " if cond else "[FAIL] ") + name + (f"  — {detail}" if detail else ""), flush=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def log_message(self, *a):
        pass


def serve():
    """포트가 이미 쓰이면 다음 포트로 넘어갑니다."""
    socketserver.TCPServer.allow_reuse_address = True
    last = None
    for port in range(PORT, PORT + 12):
        try:
            httpd = socketserver.TCPServer(("127.0.0.1", port), Handler)
        except OSError as e:
            last = e
            continue
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        return port
    raise last


# ── 독립 검증 도구 (앱 코드를 쓰지 않고 따로 계산) ──────────────────────
def k_weight(x, fs):
    G, Q, fc = 3.999843853973347, 0.7071752369554196, 1681.974450955533
    K = np.tan(np.pi * fc / fs)
    Vh = 10 ** (G / 20)
    Vb = Vh ** 0.4996667741545416
    a0 = 1 + K / Q + K * K
    b = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0]
    a = [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]
    y = sg.lfilter(b, a, x)
    Q2, fc2 = 0.5003270373238773, 38.13547087602444
    K2 = np.tan(np.pi * fc2 / fs)
    a02 = 1 + K2 / Q2 + K2 * K2
    b2 = [1 / a02, -2 / a02, 1 / a02]
    a2 = [1, 2 * (K2 * K2 - 1) / a02, (1 - K2 / Q2 + K2 * K2) / a02]
    return sg.lfilter(b2, a2, y)


def read_wav(path):
    w = wave.open(str(path))
    p = w.getparams()
    raw = w.readframes(p.nframes)
    w.close()
    if p.sampwidth == 2:
        data = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
    elif p.sampwidth == 3:
        b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        v = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
        v = np.where(v >= 1 << 23, v - (1 << 24), v)
        data = v.astype(np.float64) / 8388608.0
    else:
        raise ValueError("지원하지 않는 비트 심도")
    return p, data.reshape(-1, p.nchannels)


def integrated_lufs(data, fs):
    e = np.zeros(len(data))
    for c in range(data.shape[1]):
        e += k_weight(data[:, c], fs) ** 2
    blk, hop = int(round(0.4 * fs)), int(round(0.1 * fs))
    if len(e) < blk:
        return float(-0.691 + 10 * np.log10(e.mean())) if e.mean() > 0 else -np.inf
    energies = np.array([e[s:s + blk].mean() for s in range(0, len(e) - blk + 1, hop)])
    energies = energies[energies > 10 ** ((-70 + 0.691) / 10)]
    energies = energies[energies > energies.mean() * 0.1]
    return float(-0.691 + 10 * np.log10(energies.mean()))


def true_peak_db(data):
    up = sg.resample_poly(data, 4, 1, axis=0)
    return float(20 * np.log10(np.abs(up).max()))


def peak_db(data):
    return float(20 * np.log10(np.abs(data).max()))


def verify_export(tag, path, sr, bd):
    p, d = read_wav(path)
    check(f"{tag} · 샘플레이트 {sr}", p.framerate == sr, str(p.framerate))
    check(f"{tag} · 비트 심도 {bd}bit", p.sampwidth * 8 == bd, f"{p.sampwidth*8}bit")
    check(f"{tag} · 스테레오", p.nchannels == 2, str(p.nchannels))
    check(f"{tag} · 길이 20초", abs(p.nframes / p.framerate - 20.0) < 0.05, f"{p.nframes / p.framerate:.3f}s")
    pk = peak_db(d)
    check(f"{tag} · 피크 ≤ −0.85 dBFS", pk <= -0.85, f"{pk:.2f} dBFS")
    lufs = integrated_lufs(d, p.framerate)
    check(f"{tag} · 음압 −10 LUFS (±0.6)", abs(lufs + 10) < 0.6, f"{lufs:.2f} LUFS")
    tp = true_peak_db(d)
    check(f"{tag} · 트루피크 ≤ −0.9 dBTP", tp <= -0.9, f"{tp:.2f} dBTP")
    check(f"{tag} · 용량 1MB 이상", path.stat().st_size > 1024 * 1024, f"{path.stat().st_size/1024/1024:.1f}MB")


def run():
    port = serve()
    url = f"http://127.0.0.1:{port}/index.html"
    errs = []
    p_fixt, d_fixt = read_wav(FIXTURE)
    ref_lufs = integrated_lufs(d_fixt, p_fixt.framerate)
    downloads = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(args=[
            "--no-sandbox",
            "--autoplay-policy=no-user-gesture-required",
        ])
        try:
            ctx = browser.new_context(viewport={"width": 1280, "height": 950}, device_scale_factor=1,
                                      accept_downloads=True)
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
            pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)

            # ── 1. 첫 화면 ────────────────────────────────────────────
            pg.goto(url, wait_until="networkidle")
            pg.wait_for_timeout(700)
            check("페이지 로드 · 제목", "마스터링" in pg.title(), pg.title())
            check("콘솔/페이지 오류 0건 (첫 로드)", len(errs) == 0, "; ".join(errs[:3]))
            check("빈 상태 안내", "음원을 불러오세요" in pg.inner_text("#fileName"))
            check("음원 없을 때 내보내기 잠김", pg.is_disabled("#btnExport"))
            check("프리셋 4종 표시", pg.eval_on_selector_all("#presets .preset", "e => e.length") == 4)
            check("기본 선택 = 국내 음원 유통 표준", pg.inner_text("#presetName").startswith("국내"))

            # ── 2. 음원 불러오기 ──────────────────────────────────────
            pg.set_input_files("#fileInput", str(FIXTURE))
            pg.wait_for_function("window.MasteringApp && window.MasteringApp.state.analyzed === true",
                                 timeout=180000)
            pg.wait_for_timeout(300)
            check("길이 표시", pg.inner_text("#statDur") == "0:20", pg.inner_text("#statDur"))
            check("샘플레이트 표시", pg.inner_text("#statRate") == "44.1 kHz", pg.inner_text("#statRate"))
            check("채널 표시", pg.inner_text("#statCh") == "스테레오", pg.inner_text("#statCh"))
            check("입력 피크 −3.0 dB", pg.inner_text("#statPeak").startswith("−3.0"),
                  pg.inner_text("#statPeak"))
            shown = float(pg.inner_text("#statLufs").replace("−", "-").replace(" LUFS", ""))
            check("추정 음압(LUFS) 정확도", abs(shown - ref_lufs) < 0.25,
                  f"화면 {shown:.2f} / 독립계산 {ref_lufs:.2f}")
            check("트루피크 표시", pg.inner_text("#statTp").startswith("−3.0"), pg.inner_text("#statTp"))

            painted = pg.evaluate("""() => {
                const c = document.getElementById('wave');
                const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                let n = 0;
                for (let i = 0; i < d.length; i += 4) if (d[i] + d[i+1] + d[i+2] > 240) n++;
                return n / (d.length / 4);
            }""")
            check("파형 그려짐", painted > 0.05, f"밝은 픽셀 {painted*100:.1f}%")

            # ── 3. 프리셋 → 음압 정규화 ───────────────────────────────
            pg.wait_for_function("window.MasteringApp.state.estimate !== null", timeout=180000)
            est = pg.evaluate("window.MasteringApp.getDebug().estimate")
            check("프리셋 ① 국내 기준 음압 −10.0 LUFS", abs(est["lufs"] + 10) < 0.3,
                  f'{est["lufs"]:.2f} LUFS')
            check("트루피크 −1.0 dBTP 이하", est["truePeakDb"] <= -0.95, f'{est["truePeakDb"]:.2f} dBTP')
            check("마스터 상태 문구", "LUFS" in pg.inner_text("#statusText"),
                  pg.inner_text("#statusText")[:40])

            pg.click('[data-preset="global"]')
            pg.wait_for_function("Math.abs(MasteringApp.state.estimate.lufs + 14) < 0.35", timeout=180000)
            check("프리셋 ② 글로벌 −14 LUFS", True,
                  f'{pg.evaluate("MasteringApp.state.estimate.lufs"):.2f}')
            check("프리셋 칩 · 목표 표시 갱신", "글로벌" in pg.inner_text("#presetName")
                  and pg.inner_text("#targetRead").startswith("−14.0"),
                  pg.inner_text("#presetName") + " / " + pg.inner_text("#targetRead"))

            pg.click('[data-preset="ballad"]')
            pg.wait_for_function("Math.abs(MasteringApp.state.estimate.lufs + 13) < 0.35", timeout=180000)
            check("프리셋 ③ 발라드 −13 LUFS", True,
                  f'{pg.evaluate("MasteringApp.state.estimate.lufs"):.2f}')

            pg.click('[data-preset="dance"]')
            pg.wait_for_function("Math.abs(MasteringApp.state.estimate.lufs + 9) < 0.4", timeout=180000)
            check("프리셋 ④ 트로트·댄스 −9 LUFS", True,
                  f'{pg.evaluate("MasteringApp.state.estimate.lufs"):.2f}')
            pg.click('[data-preset="kr"]')
            pg.wait_for_function("Math.abs(MasteringApp.state.estimate.lufs + 10) < 0.35", timeout=180000)

            # ── 4. EQ · A/B · 음량 매칭 ──────────────────────────────
            pg.evaluate("""() => {
                const el = document.getElementById('eqLow');
                el.value = '6';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }""")
            pg.wait_for_timeout(200)
            check("EQ 저음 슬라이더 → 파라미터",
                  abs(pg.evaluate("MasteringApp.state.params.eq.low") - 6) < 0.01, pg.inner_text("#eqLowV"))
            check("직접 조정 시 프리셋 칩 '직접 조정'", pg.inner_text("#presetName") == "직접 조정",
                  pg.inner_text("#presetName"))
            pg.click("#btnReset")
            pg.wait_for_timeout(500)
            check("프리셋 값 되돌리기",
                  abs(pg.evaluate("MasteringApp.state.params.eq.low") - 0.8) < 0.01, pg.inner_text("#eqLowV"))

            pg.click("#abB")
            pg.wait_for_timeout(400)
            gains = pg.evaluate("[MasteringApp.engine.dryGain.gain.value, MasteringApp.engine.wetGain.gain.value]")
            actx = pg.evaluate("[MasteringApp.engine.ctx.state, MasteringApp.engine.ctx.currentTime]")
            check("B 마스터 전환 (원본 음소거)", pg.evaluate("MasteringApp.state.ab") == "B"
                  and gains[0] < 0.01 and gains[1] > 0.1,
                  f"dry {gains[0]:.3f} / wet {gains[1]:.3f} / ctx {actx}")
            pg.click("#abA")
            pg.wait_for_timeout(300)
            gains = pg.evaluate("[MasteringApp.engine.dryGain.gain.value, MasteringApp.engine.wetGain.gain.value]")
            check("A 원본 복귀", gains[0] > 0.99 and gains[1] < 0.01, f"dry {gains[0]:.3f} / wet {gains[1]:.3f}")

            pg.uncheck("#matchChk")
            pg.wait_for_timeout(150)
            check("음량 매칭 끄기", pg.evaluate("MasteringApp.engine.match") is False)
            pg.check("#matchChk")

            # ── 5. 재생 · 탐색 ───────────────────────────────────────
            pg.click("#btnPlay")
            pg.wait_for_timeout(1600)
            pos = pg.evaluate("MasteringApp.engine.position()")
            playing = pg.evaluate("MasteringApp.engine.playing")
            actx = pg.evaluate("[MasteringApp.engine.ctx.state, MasteringApp.engine.ctx.currentTime]")
            check("재생 · 재생 위치 진행", playing is True and pos > 0.8, f"{pos:.2f}s / ctx {actx}")
            check("재생 시간 표시", pg.inner_text("#tCur") != "0:00", pg.inner_text("#tCur"))

            box = pg.locator("#wave").bounding_box()
            pg.mouse.click(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
            pg.wait_for_timeout(400)
            pos = pg.evaluate("MasteringApp.engine.position()")
            check("파형 클릭 → 타임라인 탐색(10초)", abs(pos - 10.0) < 0.8, f"{pos:.2f}s")

            pg.click("#abB")
            pg.wait_for_timeout(700)
            pg.evaluate("window.scrollTo(0, 0)")
            pg.wait_for_timeout(400)
            # 전체 화면 캡처에서는 고정 바가 한 번만 보이도록 잠시 fixed 를 풉니다
            sticky = pg.add_style_tag(content=".transport{position:static !important}")
            pg.screenshot(path=str(SHOTS / "pc_1280.png"), full_page=True)
            sticky.evaluate("el => el.remove()")
            pg.click("#btnPlay")

            # ── 6. WAV 내보내기 (44.1kHz / 16bit) ────────────────────
            pg.click('[data-preset="kr"]')
            pg.wait_for_function("Math.abs(MasteringApp.state.estimate.lufs + 10) < 0.35", timeout=180000)
            pg.evaluate("""() => {
                const el = document.getElementById('exportName');
                el.value = 'gangneung_master';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }""")
            with pg.expect_download(timeout=300000) as dl:
                pg.click("#btnExport")
            f1 = SHOTS / "export_44k16.wav"
            dl.value.save_as(str(f1))
            downloads["44k16"] = f1
            pg.wait_for_selector("#exportResult", state="visible", timeout=300000)
            pg.wait_for_timeout(300)
            check("내보내기 완료 카드", "44.1 kHz" in pg.inner_text("#resFormat"),
                  pg.inner_text("#resFormat"))
            dbg = pg.evaluate("window.MasteringApp.getDebug().lastExport")
            check("앱 보고 트루피크 ≤ −0.95 dBTP", dbg["truePeakDb"] <= -0.95, f'{dbg["truePeakDb"]:.2f}')
            check("앱 보고 음압 −10.0 LUFS", abs(dbg["lufs"] + 10) < 0.3, f'{dbg["lufs"]:.2f}')
            pg.wait_for_timeout(3200)  # 안내 토스트가 사라진 뒤
            pg.locator(".export").scroll_into_view_if_needed()
            pg.wait_for_timeout(400)
            pg.locator(".export").screenshot(path=str(SHOTS / "export_done_44k16.png"))

            # ── 7. WAV 내보내기 (48kHz / 24bit) ─────────────────────
            pg.click('#srSeg [data-sr="48000"]')
            pg.click('#bdSeg [data-bd="24"]')
            pg.evaluate("""() => {
                const el = document.getElementById('exportName');
                el.value = 'gangneung_master_48k';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }""")
            with pg.expect_download(timeout=300000) as dl2:
                pg.click("#btnExport")
            f2 = SHOTS / "export_48k24.wav"
            dl2.value.save_as(str(f2))
            downloads["48k24"] = f2
            pg.wait_for_timeout(1500)
            check("내보내기 결과 카드 갱신", "48 kHz" in pg.inner_text("#resFormat"),
                  pg.inner_text("#resFormat"))

            # ── 8. 모바일 레이아웃 ──────────────────────────────────
            pg.wait_for_timeout(2800)   # 완료 안내 토스트가 사라진 뒤
            for w in (390, 360):
                pg.set_viewport_size({"width": w, "height": 860})
                pg.wait_for_timeout(500)
                over = pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
                check(f"모바일 {w}px · 가로 넘침 없음", over <= 1, f"{over}px")
                vis = pg.evaluate("""(w) => {
                    const ids = ['#wave', '#presets', '#btnExport', '#estimateLufs', '#btnPlay'];
                    return ids.every(s => { const e = document.querySelector(s); const r = e.getBoundingClientRect();
                        return r.width > 0 && r.left >= -1 && r.right <= w + 1; });
                }""", w)
                check(f"모바일 {w}px · 핵심 요소 화면 안", vis)
                sticky = pg.add_style_tag(content=".transport{position:static !important}")
                pg.wait_for_timeout(200)
                pg.screenshot(path=str(SHOTS / f"mobile_{w}.png"), full_page=True)
                sticky.evaluate("el => el.remove()")
            pg.set_viewport_size({"width": 1280, "height": 950})

            # ── 9. MP3 불러오기 (실제 수노 음원) ────────────────────
            if MP3.exists():
                pg.set_input_files("#fileInput", str(MP3))
                pg.wait_for_function(
                    "window.MasteringApp.state.analyzed === true && "
                    "window.MasteringApp.state.info.name.endsWith('.mp3')", timeout=300000)
                mp = pg.evaluate("window.MasteringApp.getDebug().file")
                check("MP3 디코딩 · 길이 30초 이상", mp["duration"] > 30, f'{mp["duration"]:.1f}s')
                check("MP3 샘플레이트 48kHz", mp["sampleRate"] == 48000, str(mp["sampleRate"]))
                check("MP3 음압 계산", mp["lufs"] < 0, f'{mp["lufs"]:.2f} LUFS')
            else:
                print("[SKIP] 실제 MP3 없음")

            check("콘솔/페이지 오류 0건 (전체)", len(errs) == 0, "; ".join(errs[:4]))
        except Exception:
            errs.append("test! " + traceback.format_exc().splitlines()[-1])
            print("[ERROR]", traceback.format_exc())
        finally:
            try:
                browser.close()
            except Exception:
                pass

    # ── 내려받은 WAV 독립 검증 (브라우저를 닫은 뒤 메모리를 비우고) ──
    if "44k16" in downloads:
        verify_export("44.1k/16bit", downloads["44k16"], 44100, 16)
    if "48k24" in downloads:
        verify_export("48k/24bit", downloads["48k24"], 48000, 24)

    ok = sum(1 for _, c, _ in results if c)
    print("\n" + "=" * 64)
    print(f"총 {len(results)}개 중 {ok}개 통과" + ("" if ok == len(results) else f" · {len(results)-ok}개 실패"))
    for name, c, detail in results:
        if not c:
            print("  [FAIL]", name, "—", detail)
    print("=" * 64)
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(run())
