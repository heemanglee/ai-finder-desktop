# AI Finder Desktop

This directory contains the project layout for the macOS and Windows app. The app is built with Electron and TypeScript with a React interface. The interface, local file services, and indexing worker ship together as one desktop application.

## Stack

| Area                           | Choice                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Build                          | electron-vite for the main, preload, and renderer builds                                                                                   |
| Installers                     | electron-builder for macOS ARM64 and Windows x64                                                                                           |
| Indexing worker                | Electron `utilityProcess`, so a crash during text extraction or embedding does not take down the app                                       |
| Interface styles               | Plain CSS ported from the prototype's `tokens.css` and `finder.css` with the same class names, and no CSS reset such as Tailwind preflight |
| Interface state                | Zustand                                                                                                                                    |
| IPC input validation           | zod, with shared types in `src/shared/`                                                                                                    |
| Unit tests                     | Vitest                                                                                                                                     |
| Interface and end-to-end tests | Playwright, including the prototype's visual reference tests run against the renderer dev server                                           |
| Package manager                | npm                                                                                                                                        |
| Code style                     | ESLint and Prettier                                                                                                                        |

Tool versions are pinned to the latest stable releases when the package configuration is created. The project MVP specification records the reasons for each choice.

## Checks

Run `npm install` once after cloning. It installs the Git hooks through Husky. Run `npx playwright install chromium` once for the interface tests.

| Command                | What it checks                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`    | TypeScript in strict mode                                                                                                 |
| `npm run lint`         | ESLint with type-aware rules, such as unawaited Promises, and React hooks rules in the renderer                           |
| `npm run format:check` | Prettier formatting                                                                                                       |
| `npm run deps:check`   | Process boundaries in `.dependency-cruiser.cjs`, for example that the renderer imports neither main code nor Node modules |
| `npm run unused`       | Unused files, exports, and dependencies with Knip                                                                         |
| `npm test`             | Unit tests with Vitest                                                                                                    |
| `npm run build:check`  | Builds the app as it ships and checks that `out/preload` and `out/renderer` contain no mock preload code or sample text   |
| `npm run test:ui`      | Interface tests with Playwright against the renderer dev server, for example that the window regions match the prototype  |
| `npm run check`        | All of the above                                                                                                          |

`npm run visual` runs the prototype's visual reference tests in `../docs/prototypes/finder/visual` against the renderer dev server, as described in the screen contract. Run `npm install` in that folder first. The script starts the renderer dev server, or uses `TARGET_URL` if a server is already running, and passes extra arguments to Playwright, for example `npm run visual -- -g "01"`. Set `AIF_VISUAL_DIR` when this repository is not checked out as `desktop/` in the project. Failed states leave expected, actual, and diff images in the visual folder's `test-results/`.

Some tests are slow or need files that are not in the repository, so they run only when asked:

| Command                                                    | What it checks                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `AIF_SCALE=1 npm test`                                     | Search time of the index store at MVP scale (2,000 documents)                                                     |
| `AIF_MODEL_PATH=<KURE-v1-Q8_0.gguf> npm test`              | The KURE-v1 embedder with the real model file                                                                     |
| `AIF_MODEL_PATH=<KURE-v1-Q8_0.gguf> npm run test:electron` | Builds the app and checks in Electron that main and the renderer stay responsive while the worker processes files |

`AIF_TEST_HIDE_WINDOW=1` keeps the app out of sight: the window is never shown, and on macOS the app has no Dock icon and never takes the focus. Playwright still drives, clicks, and screenshots the page. `test:electron` and `test:package` set it by default (`AIF_TEST_HIDE_WINDOW=0` shows the window). Set it too in any script that launches Electron to check the app. The renderer UI tests and `npm run visual` already run in headless Chromium.

Before each commit, the pre-commit hook runs ESLint and Prettier on staged files, then the type check and the process boundary check. A failed check stops the commit. On every pull request and every push to `main`, GitHub Actions runs `.github/workflows/check.yml`, which runs all of the checks.

## Running the app

| Command                | What it does                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`          | Starts the renderer dev server and opens the app window with hot reload                                                |
| `npm run dev:renderer` | Serves only the renderer at `http://127.0.0.1:5173/` for a browser, without Electron. `RENDERER_PORT` changes the port |
| `npm run build`        | Builds the main process, preload script, indexing worker, and renderer into `out/`                                     |
| `npm start`            | Opens the app from the last build                                                                                      |

### Mock preload

`AIF_PRELOAD` chooses what `window.aiFinder` is. `ipc` (the default) forwards each call to main. `mock` answers from the prototype's sample folders and files (`src/preload/mock/`), with the prototype's suggested questions, answers, and search scope progress (400 ms to scan, then 600 ms per document). It follows the same contract in `src/shared/`, including large folder confirmation, the included items list, `temporarily-unavailable` skips, and `modified-on-disk` saves.

| Command                        | Preload                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                  | IPC to main                                                                                                                                       |
| `AIF_PRELOAD=mock npm run dev` | Mock, in the Electron window. The value is fixed when the preload is built, so a normal build leaves it out (`npm run build:check` verifies this) |
| `npm run dev:renderer`         | Always the mock: a browser has no Electron preload, so the dev server loads `src/preload/mock/browser.ts` first                                   |

The mock takes its times from `Date` and `setTimeout`, so a fixed clock (Playwright `page.clock`, Vitest fake timers) gives the same screens every run. `createMockApi(options)` changes the timings, lowers the 2,000-document confirmation threshold, or marks documents as temporarily unavailable for tests.

The main process opens one 1280 × 800 window and runs the indexing worker in an Electron `utilityProcess`, started on the first search scope request. The worker stops when the app quits. The renderer runs sandboxed with context isolation and reaches the rest of the app only through the preload API.

Main starts the worker on the first search scope request, not at launch. The worker exits after three minutes without a queued job, which unloads the embedding model, and the next request starts it again. Main answers `searchScope.jobs()` from its own copy of the jobs, so the list stays available while the worker is down.

## Installers

MVP 1 ships a macOS ARM64 dmg and a Windows x64 nsis installer, built with electron-builder from `electron-builder.config.ts`.

| Command                                         | What it does                                                                                                                                                                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run package`                               | Runs `npm run build:check`, which builds with the IPC preload and fails if mock preload code is left in, then builds the installer for the current OS into `dist/`                                                         |
| `AIF_APP_EXECUTABLE=<app> npm run test:package` | Checks an installed app: it lists a folder through main, runs a search scope job that loads the three native modules, keeps them outside `app.asar`, and has the macOS folder access texts and a complete ad-hoc signature |

Build each installer on its own OS, because the native modules are not built on one OS for another. The **Package** workflow (`.github/workflows/package.yml`) does this on a macOS ARM64 and a Windows x64 runner: start it from the Actions tab (**Run workflow**), and download `ai-finder-mac-arm64` and `ai-finder-win-x64` from the run's artifacts. To build a branch before it is merged, run `gh workflow run package.yml --ref <branch>`. It also installs each installer into a temporary folder and runs `npm run test:package`. It does not run on pull requests. No GitHub release is published and the app does not update itself.

`better-sqlite3`, `sqlite-vec`, and `node-llama-cpp` with its llama.cpp binaries (Metal on macOS, Vulkan and CPU on Windows) are unpacked next to `app.asar` in `app.asar.unpacked`, because the OS loads them from a real file. The models are not in the installer: the app downloads them on first use. `AIF_MODEL_PATH=<KURE-v1-Q8_0.gguf>` makes `npm run test:package` embed the documents with the real model; without it, a stand-in model file makes the job stop right after node-llama-cpp loads.

### Opening the app for the first time

The installers are not signed with a developer certificate or notarized, so the OS warns on first launch. The macOS app has only an ad-hoc signature, which Apple Silicon requires to run it.

- **macOS**: Open the dmg and drag **AI Finder** to Applications. When you open it, macOS says it cannot verify the developer. Close the message, open **System Settings → Privacy & Security** (시스템 설정 → 개인정보 보호 및 보안), choose **Open Anyway** (그래도 열기) next to the AI Finder message, and confirm with **Open** (열기). Later launches open normally. When you first open Desktop, Documents, or Downloads, macOS asks for access to the folder.
- **Windows**: Run `AI Finder-Setup-<version>-win-x64.exe`. When Microsoft Defender SmartScreen says it protected your PC, choose **More info** (추가 정보) and then **Run anyway** (실행). The installer installs the app for the current user and opens it.

## Development status

The app skeleton, build scripts, and check tooling are in place. The preload API contract is defined in `src/shared/`. The renderer draws the window frame with styles ported from the prototype and shows the first folder read-only: sidebar places, folder name, summary bar, list view with search state marks, and path bar. Sorting, selection, the other views, and the panel come with later tickets. The project MVP specification defines the requirements and acceptance criteria for implementation.

## Source layout

| Path                    | Responsibility                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `src/renderer/`         | React views for the Finder-style file list, folder summary bar, search panel, and indexing progress                    |
| `src/preload/`          | The limited API available to the interface for listing folders, opening files, searching, and requesting index updates |
| `src/main/`             | App and window lifecycle, operating system file operations, search requests, and starting or cancelling indexing jobs  |
| `src/workers/indexing/` | Scanning subfolders, detecting file changes, extracting text, generating embeddings, and updating the index            |
| `src/shared/`           | Types and validation rules for search results and job status shared across processes                                   |
| `tests/`                | Tests for file browsing, indexing, and opening an original file from search results                                    |

When a user chooses **Include in search** or **Refresh search scope**, the interface sends a request through the preload API. The main process starts the indexing worker, which extracts text and generates embeddings. The interface displays progress so the user can continue browsing other folders during the update.

Run builds and tests from the root of this desktop app repository.
