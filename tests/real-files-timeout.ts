/**
 * The time limit for tests and hooks that work on real files in the temporary
 * folder: renaming and removing folders, SQLite commits, and starting `cmd` or
 * `attrib` on Windows.
 *
 * Measured on the windows-latest CI runner (AIF-60): these calls usually take 0
 * to 25 ms, but now and then a single call stops for 1 to 4 s. A folder rename
 * took 3.3 s, removing a watched folder 3.5 s, removing a test folder 4.1 s,
 * and starting `cmd` 3.4 s. Real-time virus scanning is off on the runner, so
 * these are delays of the runner's disk and process start. A test with two such
 * calls, or with a few seconds of planned waiting, went past the default 5 s.
 */
export const REAL_FILES_TIMEOUT_MS = 30_000;
