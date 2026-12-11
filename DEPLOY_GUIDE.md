# 배포 안내 (GitHub Pages · Vercel)

`work_mastering_web/`는 **빌드가 필요 없는 순수 정적 사이트**입니다.
`index.html` 하나면 되고, 서버 코드·환경변수·DB·로그인이 없습니다.
올리면 어디서든(폰 포함) 같은 주소로 마스터링을 할 수 있습니다.

> **지금 배포되어 있습니다** — <https://10080golf-code.github.io/mastering-studio/>
> (GitHub Pages, `main` 브랜치 루트). 고친 내용을 올리는 방법은 아래 1-4장.

---

## 0. 지금 상태 (2026-12-11 배포 완료)

| 항목 | 값 |
|---|---|
| 라이브 | <https://10080golf-code.github.io/mastering-studio/> |
| 저장소 | <https://github.com/10080golf-code/mastering-studio> (public) |
| Pages 소스 | `gh-pages` 브랜치 / `/(root)` · 빌드 상태 built |
| `main` 브랜치 | 앱 코드 + `README.md`·`DEPLOY_GUIDE.md` + `test/`·`test_web.py` (Pages 는 main 을 보지 않습니다) |
| 올릴 폴더 | `work_mastering_web/` |
| 서버 필요 | 없음 (정적 파일만) |

고친 내용을 올릴 때는 `sh repos/push_mastering.sh` 한 번이면 `main` 과 `gh-pages` 가 함께 갱신되고 Pages 가 다시 배포됩니다.

---

## 1. GitHub Pages (무료 · 추천)

### 1-1. 저장소 만들기
<https://github.com/new> 에서
* Repository name: `mastering-studio`
* Visibility: **Public** (Pages를 무료로 쓰려면 공개여야 합니다)
* Add a README file: 체크하지 않아도 됩니다 → **Create repository**

### 1-2. 파일 올리기 (명령줄)
```bash
cd /workspace
mkdir -p repos/mastering-studio
cp -r work_mastering_web/index.html work_mastering_web/styles.css work_mastering_web/js \
      work_mastering_web/README.md work_mastering_web/DEPLOY_GUIDE.md \
      repos/mastering-studio/
cd repos/mastering-studio
git init -b main
git add .
git commit -m "마스터링 스튜디오: 음원 유통 기준 WAV 마스터링 웹"
git remote add origin https://github.com/10080golf-code/mastering-studio.git
git push -u origin main
```

> 이 작업 공간의 `git`/`gh`는 이미 청풍 님 GitHub(@10080golf-code)에 연결되어 있습니다.
> `repos/push_mastering.sh` 를 쓰면 위 과정을 한 번에 할 수 있습니다 (아래 4장).

### 1-3. Pages 켜기 (지금은 이미 켜져 있음)
저장소 → **Settings → Pages**
* Source: **Deploy from a branch**
* Branch: **`gh-pages`** / 폴더: **/ (root)** → **Save**

1~2분 뒤 <https://10080golf-code.github.io/mastering-studio/> 가 열립니다.
(`main` / root 로 골라도 index.html 이 루트에 있어 똑같이 열립니다. 다만 배포용으로는
`gh-pages` 가 가볍습니다 — 테스트·문서가 빠진 정적 파일만 있습니다.)

### 1-4. 고친 뒤 반영
```bash
sh repos/push_mastering.sh
```
(원본 `work_mastering_web/` → `main` 커밋·푸시 → `gh-pages` 에 정적 파일만 푸시 → Pages 자동 재배포)

---

## 2. Vercel (끌어다 놓기, 가장 쉬움)

1. <https://vercel.com/new> → **Deploy**
2. `work_mastering_web` 폴더를 통째로 드래그
3. Framework Preset: **Other**, Build Command: 비움, Output Directory: 비움
4. **Deploy** → `https://<프로젝트>.vercel.app`

명령줄로 하려면:
```bash
cd work_mastering_web
npx vercel            # 처음이면 로그인
npx vercel --prod     # 배포
```
`vercel.json`은 필요 없습니다(SPA 라우팅을 쓰지 않으므로).

---

## 3. 내 PC에서만 쓰기 (인터넷 없이)

```bash
cd work_mastering_web
python3 -m http.server 8080
# 브라우저에서 http://localhost:8080
```
`index.html`을 더블클릭해 `file://`로 열어도 대부분 동작하지만,
브라우저에 따라 오디오 디코딩이 막히는 경우가 있어 **로컬 서버 방식**을 권합니다.

---

## 4. `repos/push_mastering.sh` 가 하는 일

```
1) work_mastering_web 에서 index.html·styles.css·js/·test/·test_web.py·문서를 repos/mastering-studio 로 복사
2) 바뀐 내용이 있으면 커밋하고 main 으로 푸시
3) gh-pages 브랜치에 배포용 정적 파일(index.html·styles.css·js/·.nojekyll)만 올려 푸시
4) Pages 빌드 상태와 라이브 응답 코드 확인
```

```bash
sh repos/push_mastering.sh          # 복사 + 커밋 + 푸시(main·gh-pages) + 상태 확인
sh repos/push_mastering.sh pages    # 푸시 없이 Pages 상태만 확인
```

처음 한 번은 저장소가 없으면 안내만 하고 멈춥니다.
<https://github.com/new?name=mastering-studio&visibility=public> 에서 빈 public 저장소를 만든 뒤 다시 실행하세요.
(Pickle의 GitHub 연결이 "선택한 저장소만"으로 되어 있으면
<https://github.com/apps/pickle/installations/new> 에서 이 저장소를 추가해야 푸시됩니다.)

---

## 5. 배포 후 확인할 것

* 첫 화면이 뜨고 콘솔 오류가 없는지 — `python3 work_mastering_web/live_check.py https://10080golf-code.github.io/mastering-studio/`
  (프리셋 4종 · EQ 5밴드 · 모바일 가로 넘침 · 콘솔 오류를 확인하고 `shots/live_home.png` 를 남깁니다)
* MP3 하나를 올려 파형·음압이 표시되는지
* `WAV로 내보내기` → 내려받은 파일이 44.1kHz/16bit(또는 48kHz/24bit)로 열리는지
* 폰에서 열었을 때 가로 스크롤이 생기지 않는지
* HTTPS 주소인지 (마이크·오디오 API는 HTTPS에서 가장 안정적입니다)

음원은 서버로 전송되지 않으므로, 배포해도 곡 파일이 저장소에 올라가지 않습니다.
(시험용 음원 `test/fixtures/`와 `shots/`의 WAV는 배포 대상에서 제외합니다.)
