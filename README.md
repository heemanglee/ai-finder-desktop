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
| `npm run test:ui`      | Interface tests with Playwright against the renderer dev server, for example that the window regions match the prototype  |
| `npm run check`        | All of the above                                                                                                          |

`npm run visual` runs the prototype's visual reference tests in `../docs/prototypes/finder/visual` against the renderer dev server, as described in the screen contract. Run `npm install` in that folder first. The script starts the renderer dev server, or uses `TARGET_URL` if a server is already running, and passes extra arguments to Playwright, for example `npm run visual -- -g "01"`. Set `AIF_VISUAL_DIR` when this repository is not checked out as `desktop/` in the project. Failed states leave expected, actual, and diff images in the visual folder's `test-results/`.

Some tests are slow or need files that are not in the repository, so they run only when asked:

| Command                                                    | What it checks                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `AIF_SCALE=1 npm test`                                     | Search time of the index store at MVP scale (2,000 documents)                                                     |
| `AIF_MODEL_PATH=<KURE-v1-Q8_0.gguf> npm test`              | The KURE-v1 embedder with the real model file                                                                     |
| `AIF_MODEL_PATH=<KURE-v1-Q8_0.gguf> npm run test:electron` | Builds the app and checks in Electron that main and the renderer stay responsive while the worker processes files |

Before each commit, the pre-commit hook runs ESLint and Prettier on staged files, then the type check and the process boundary check. A failed check stops the commit. On every pull request and every push to `main`, GitHub Actions runs `.github/workflows/check.yml`, which runs all of the checks.

## Running the app

| Command                | What it does                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`          | Starts the renderer dev server and opens the app window with hot reload                                                |
| `npm run dev:renderer` | Serves only the renderer at `http://127.0.0.1:5173/` for a browser, without Electron. `RENDERER_PORT` changes the port |
| `npm run build`        | Builds the main process, preload script, indexing worker, and renderer into `out/`                                     |
| `npm start`            | Opens the app from the last build                                                                                      |

The main process opens one 1280 × 800 window and starts the indexing worker as an Electron `utilityProcess`. The worker stops when the app quits. The renderer runs sandboxed with context isolation and reaches the rest of the app only through the preload API.

Main starts the worker on the first search scope request, not at launch. The worker exits after three minutes without a queued job, which unloads the embedding model, and the next request starts it again. Main answers `searchScope.jobs()` from its own copy of the jobs, so the list stays available while the worker is down.

## Development status

The app skeleton, build scripts, and check tooling are in place. The preload API contract is defined in `src/shared/`. The renderer draws the empty window frame (sidebar, toolbar, file view, assistant panel, and path bar) with styles ported from the prototype. The project MVP specification defines the requirements and acceptance criteria for implementation.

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
