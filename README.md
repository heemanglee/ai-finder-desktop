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

Run `npm install` once after cloning. It installs the Git hooks through Husky.

| Command                | What it checks                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`    | TypeScript in strict mode                                                                                                 |
| `npm run lint`         | ESLint with type-aware rules, such as unawaited Promises, and React hooks rules in the renderer                           |
| `npm run format:check` | Prettier formatting                                                                                                       |
| `npm run deps:check`   | Process boundaries in `.dependency-cruiser.cjs`, for example that the renderer imports neither main code nor Node modules |
| `npm run unused`       | Unused files, exports, and dependencies with Knip                                                                         |
| `npm test`             | Unit tests with Vitest                                                                                                    |
| `npm run check`        | All of the above                                                                                                          |

Before each commit, the pre-commit hook runs ESLint and Prettier on staged files, then the type check and the process boundary check. A failed check stops the commit. On every pull request and every push to `main`, GitHub Actions runs `.github/workflows/check.yml`, which runs all of the checks.

## Development status

The source and test directories and the check tooling are in place. The app skeleton and the scripts for running and building the app are still pending. The project MVP specification defines the requirements and acceptance criteria for implementation.

## Source layout

| Path                    | Responsibility                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `src/renderer/`         | React views for the Finder-style file list, folder summary bar, search panel, and indexing progress                    |
| `src/preload/`          | The limited API available to the interface for listing folders, opening files, searching, and requesting index updates |
| `src/main/`             | App and window lifecycle, operating system file operations, search requests, and starting or cancelling indexing jobs  |
| `src/workers/indexing/` | Scanning subfolders, detecting file changes, extracting text, generating embeddings, and updating the index            |
| `src/shared/`           | Types and validation rules for search results and job status shared across processes                                   |
| `tests/`                | Tests for file browsing, indexing, and opening an original file from search results                                    |

When a user clicks **Refresh index**, the interface sends a request through the preload API. The main process starts the indexing worker, which extracts text and generates embeddings. The interface displays progress so the user can continue browsing other folders during the update.

Run builds and tests from the root of this desktop app repository once the scripts are available.
