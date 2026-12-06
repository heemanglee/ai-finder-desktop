# AI Finder Desktop

This directory contains the project layout for the macOS and Windows app. The planned stack is Electron and TypeScript with a React interface. The interface, local file services, and indexing worker will ship together as one desktop application.

## Development status

The source and test directories are in place. Package configuration and scripts for running and testing the app are still pending. The [MVP specification](../docs/superpowers/specs/2026-12-06-ai-finder-mvp-design.md) defines the requirements and acceptance criteria for implementation.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/renderer/` | React views for the Finder-style file list, folder summary bar, search panel, and indexing progress |
| `src/preload/` | The limited API available to the interface for listing folders, opening files, searching, and requesting index updates |
| `src/main/` | App and window lifecycle, operating system file operations, search requests, and starting or cancelling indexing jobs |
| `src/workers/indexing/` | Scanning subfolders, detecting file changes, extracting text, generating embeddings, and updating the index |
| `src/shared/` | Types and validation rules for search results and job status shared across processes |
| `tests/` | Tests for file browsing, indexing, and opening an original file from search results |

When a user clicks **Refresh index**, the interface sends a request through the preload API. The main process starts the indexing worker, which extracts text and generates embeddings. The interface displays progress so the user can continue browsing other folders during the update.

The working directory for builds and tests is `desktop/`. The project root is the Git repository for both documentation and code. See the [project README](../README.md) and [project guidelines](../AGENTS.md).
