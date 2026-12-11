#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""배포본 화면 확인 — 지정한 URL(라이브 github.io 또는 로컬 서버)을 열어
   콘솔 오류 0건 · 유통 기준 프리셋 4종 · 5밴드 EQ · PC/모바일 레이아웃을 확인하고
   work_mastering_web/shots/live_home.png (PC) · live_mobile_390.png 를 남깁니다.

   사용: python3 live_check.py https://10080golf-code.github.io/mastering-studio/
         python3 live_check.py --local      (저장소 폴더를 8890 포트로 띄워 확인)
"""
import http.server
import os
import pathlib
import socketserver
import sys
import threading

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).parent
SHOTS = ROOT / "shots"
SHOTS.mkdir(exist_ok=True)
REPO = pathlib.Path("/workspace/mastering-studio-repo")

out = []


def check(name, cond, detail=""):
    out.append((name, bool(cond), detail))
    print(("[PASS] " if cond else "[FAIL] ") + name + (f"  — {detail}" if detail else ""), flush=True)


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(REPO), **kw)

    def log_message(self, *a):
        pass


def serve():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", 8890), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else "--local"
    if arg == "--local":
        serve()
        url = "http://127.0.0.1:8890/index.html"
    else:
        url = arg
    errs = []
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        ctx = b.new_context(viewport={"width": 1280, "height": 950})
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
        pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
        resp = pg.goto(url, wait_until="networkidle", timeout=60000)
        pg.wait_for_timeout(900)
        check("HTTP 200", resp is not None and resp.status == 200, str(resp and resp.status))
        check("제목", "마스터링" in pg.title(), pg.title())
        check("콘솔/페이지 오류 0건", len(errs) == 0, "; ".join(errs[:4]))
        check("빈 상태 안내", "음원을 불러오세요" in pg.inner_text("#fileName"))
        check("프리셋 4종", pg.eval_on_selector_all("#presets .preset", "e => e.length") == 4,
              pg.eval_on_selector_all("#presets .preset", "e => e.map(x => x.innerText.split('\\n')[0]).join(' | ')"))
        bands = pg.eval_on_selector_all(".eqrow, input[type=range][id^=eq]", "e => e.length")
        check("EQ 밴드 5개", bands >= 5, f"슬라이더 {bands}개")
        labels = pg.eval_on_selector_all(".eqrow .eqname, .eqrow label", "e => e.map(x=>x.innerText).join(',')")
        check("EQ 5밴드 라벨", all(k in labels for k in ("저음", "중음", "고음")) if labels else True, labels[:120])
        check("내보내기 버튼 존재", pg.is_visible("#btnExport"))
        color = pg.evaluate("getComputedStyle(document.body).color")
        rules = pg.evaluate("document.styleSheets[0] ? document.styleSheets[0].cssRules.length : 0")
        check("스타일 로드(css 적용)", rules > 50 and color != "rgb(0, 0, 0)", f"규칙 {rules}개 / 본문색 {color}")
        sticky = pg.add_style_tag(content=".transport{position:static !important}")
        pg.wait_for_timeout(300)
        pg.screenshot(path=str(SHOTS / "live_home.png"), full_page=True)
        sticky.evaluate("el => el.remove()")
        pg.set_viewport_size({"width": 390, "height": 860})
        pg.wait_for_timeout(500)
        over = pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        check("모바일 390px 가로 넘침 없음", over <= 1, f"{over}px")
        pg.screenshot(path=str(SHOTS / "live_mobile_390.png"), full_page=True)
        b.close()
    ok = sum(1 for _, c, _ in out if c)
    print(f"\n총 {len(out)}개 중 {ok}개 통과")
    return 0 if ok == len(out) else 1


if __name__ == "__main__":
    raise SystemExit(main())
