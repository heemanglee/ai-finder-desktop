/**
 * The real file path of a file inside the installed app's `app.asar`. Installers
 * keep native libraries outside the archive, in `app.asar.unpacked`, because the
 * OS loads them from disk (electron-builder `asarUnpack`). Electron redirects
 * `require` of a `.node` addon there, but not SQLite's `loadExtension`, which
 * opens the path it is given. Paths outside an archive are returned unchanged.
 */
export function unpackedPath(path: string): string {
  return path.replace(/\.asar(?=[\\/])/, '.asar.unpacked');
}
