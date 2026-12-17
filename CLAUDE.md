# AI Finder Desktop 작업 지침

이 저장소는 AI Finder의 macOS·Windows 앱 코드다. 요구사항, 확정된 결정, 화면 기준은 상위 프로젝트 저장소(`ai-finder`)의 `docs/`에 있다. 작업 티켓은 Linear AIF 팀의 `ai-finder` 프로젝트에서 관리한다.

## 기준 문서

- MVP 명세: `docs/superpowers/specs/2026-12-06-ai-finder-mvp-design.md`. 기술 스택은 "기술 스택" 절, 모델은 "모델과 실행 방식" 절이 기준이다. 이 결정을 바꾸려면 먼저 사용자와 확정하고 명세를 고친다.
- 화면 기준: `docs/prototypes/finder/`의 시안과 `SCREEN-CONTRACT.md`.

## Node 버전

- 개발·테스트용 Node 메이저 버전은 사용 중인 Electron에 들어 있는 Node 메이저 버전과 맞춘다. 지금은 Electron 45 → Node 24다.
- Electron을 올리면 `.nvmrc`, `package.json`의 `engines.node`, `@types/node`를 함께 올린다. 확인: `ELECTRON_RUN_AS_NODE=1 npx electron -p process.versions.node`.
- Node 버전을 바꾼 뒤에는 `npm rebuild` 또는 `npm ci`로 네이티브 모듈(`better-sqlite3` 등)을 다시 빌드한다.
- Electron 45는 설치 스크립트가 없어 `npm ci` 직후에는 `node_modules/electron/dist`가 없고, `npx electron`을 처음 실행할 때 내려받는다. 비어 있어도 설치 실패가 아니다.
- npm 11은 `better-sqlite3` 설치 스크립트를 실행하지 않는다는 경고(`install-scripts`)를 낸다. `better-sqlite3`는 패키지에 든 prebuild를 쓰므로 Node와 Electron 모두에서 동작한다.

## 검사

- `npm install` 후 Husky pre-commit 훅이 ESLint·Prettier(스테이징된 파일), 타입 검사, 프로세스 경계 검사를 실행한다. `--no-verify`로 건너뛰지 않는다.
- PR을 만들기 전에 `npm run check`를 통과시킨다. GitHub Actions도 PR과 `main` push마다 같은 검사를 실행한다.
- `npm run check`는 renderer 개발 서버를 띄워 Playwright 화면 테스트(`npm run test:ui`, `tests/ui/`)도 실행한다. 처음 한 번 `npx playwright install chromium`이 필요하다.
- 테스트와 확인 스크립트에서 Electron 앱을 띄울 때는 `AIF_TEST_HIDE_WINDOW=1`을 켠다. 창을 보이지 않게 하고 macOS에서 Dock 아이콘과 포커스를 가져가지 않아 사용자의 작업을 방해하지 않는다. `test:electron`과 `test:package` 설정은 기본으로 켜고(`AIF_TEST_HIDE_WINDOW=0`이면 보인다), 직접 `electron.launch`나 `npm run dev`로 띄우는 확인 스크립트는 환경 변수에 직접 넣는다. renderer 화면 테스트와 `npm run visual`은 headless Chromium이라 창이 뜨지 않는다.
- 검사 규칙을 끄거나 낮추지 않는다. 예외가 꼭 필요하면 해당 줄에만 이유와 함께 적용하고 사용자에게 알린다.

## 프로세스 경계

- renderer는 main 코드와 Node 모듈을 import하지 않는다. 파일·검색 기능은 preload API로만 쓴다.
- renderer와 main이 주고받는 함수·데이터·이벤트 타입은 `src/shared/`에 둔다. main은 renderer에서 받은 입력을 zod로 검증한다.
- 인덱싱 worker는 Electron `utilityProcess`로 실행하고 main과 메시지로만 통신한다.
- preload는 sandbox에서 실행되어 `electron` 외 패키지를 불러올 수 없다. preload와 mock preload(`src/preload/mock/`)가 닿는 코드에서 zod 같은 패키지를 쓰지 않는다(`preload-only-electron` 규칙).
- 경계 규칙은 `.dependency-cruiser.cjs`에 있다. 새 폴더를 만들면 규칙이 그 폴더를 포함하는지 확인한다.

## 화면

- 시안의 `tokens.css`와 `finder.css`를 클래스 이름 그대로 옮긴 순수 CSS를 쓴다. Tailwind 같은 CSS 초기화 도구를 넣지 않는다.
- 상태는 Zustand store에 둔다. preload로 들어오는 진행 이벤트는 store에 쓰고, 목록 전체를 다시 그리지 않고 바뀐 표시만 갱신한다.
- 요소는 화면 계약의 접근성 이름(role과 name)을 그대로 쓴다. 화면 기준 비교 검사가 이 이름으로 요소를 찾는다.
- renderer 개발 서버(`npm run dev:renderer`)는 시안 샘플 데이터를 돌려주는 mock preload(`src/preload/mock/`)로 뜬다. Electron 창에서 mock을 쓰려면 `AIF_PRELOAD=mock npm run dev`. mock은 `src/shared/` 계약을 그대로 따르므로, 계약이 바뀌면 mock도 함께 고친다. 기본 빌드(`AIF_PRELOAD` 없음)에는 mock 코드와 샘플 문구가 남으면 안 된다. mock 파일의 최상위에 `[...].join()` 같은 호출식을 두면 번들러가 부작용을 우려해 빌드에 남기므로, 샘플 데이터는 함수 안에서 만든다. `npm run build:check`가 확인한다.
- 시안 화면 기준 비교는 `npm run visual`로 돌린다. renderer 개발 서버를 띄우고 `docs/prototypes/finder/visual`의 검사를 `TARGET_URL`로 실행한다. 실패한 상태의 기준·결과·차이 이미지는 그 폴더의 `test-results/`에 남는다.
- 화면 문구에 "인덱싱"을 쓰지 않는다. "검색 대상에 포함", "검색 대상에서 제거", "검색 대상 새로 고침"으로 표현한다.

## 모델

- 임베딩(KURE-v1)과 답변 생성(Qwen3.5-4B)은 node-llama-cpp로 기기에서 실행한다. 문서 본문과 발췌를 외부로 보내지 않는다.
- 모델 파일은 설치본에 넣지 않고 검색 기능 첫 사용 때 앱 데이터 폴더에 내려받아 SHA-256으로 검증한다. 모델이 없어도 파일 탐색과 파일 작업은 동작해야 한다.
- 모델은 필요할 때만 올리고, 쓰지 않으면 모델을 실행하는 프로세스를 종료해 내린다.

## 설치본

- 설치본 설정은 `electron-builder.config.ts`, 만드는 곳은 `.github/workflows/package.yml`(OS별 러너, 손으로 실행)이다. `npm run package`는 `build:check`로 mock 없는 IPC preload 빌드를 확인한 뒤 현재 OS 설치본을 `dist/`에 만든다.
- 네이티브 모듈과 플랫폼 바이너리는 `asarUnpack`으로 `app.asar.unpacked`에 둔다. 새 네이티브 의존성을 더하면 `NATIVE_MODULES`에 넣는다.
- Electron은 `.node` 애드온의 `require`만 `app.asar.unpacked`로 돌려준다. SQLite `loadExtension`처럼 파일 경로를 OS에 직접 넘기는 코드는 `src/workers/indexing/unpacked-path.ts`의 `unpackedPath`를 거친다. 개발 실행과 단위 테스트에서는 드러나지 않고 설치한 앱에서만 실패한다.
- macOS 앱은 ad-hoc 서명이 온전해야 열린다. electron-builder는 PR 빌드(`GITHUB_BASE_REF`가 있으면)에서 서명을 건너뛰고, 그 앱은 "손상되었기 때문에 열 수 없습니다"로 막혀 "그래도 열기"로도 열 수 없다. 패키징 워크플로는 `workflow_dispatch`로만 돌리고 macOS 빌드에 `CSC_FOR_PULL_REQUEST=true`를 둔다. `test:package`가 `codesign --verify --deep --strict`와 `Signature=adhoc`, `Info.plist` 결합을 확인한다.
- 설치본을 바꾸면 설치한 앱으로 `AIF_APP_EXECUTABLE=<실행 파일> npm run test:package`를 실행한다. macOS 확인은 dmg를 임시 폴더에 풀어서 하고 `/Applications`에 설치하지 않는다.

## 작업 티켓

- 티켓을 시작하기 전에 본문의 범위, 완료 조건, "정해진 전제", blocked by 관계를 확인한다.
- 완료 조건을 확인하는 테스트를 `tests/` 또는 해당 소스 옆 `*.test.ts`에 둔다.
