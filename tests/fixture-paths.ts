import { win32 } from 'node:path'

/** Synthetic Windows paths for pure formatting and UI tests. Never touch the filesystem. */
export function samplePath(relativePath: string): string {
  return win32.join('V:', win32.sep, 'board-fixtures', relativePath)
}

export function sampleFileUri(encodedPath: string, encodedDrive = false): string {
  const root = samplePath('').replaceAll(win32.sep, '/')
  const drive = encodedDrive ? encodeURIComponent(root.slice(0, 2).toLowerCase()) : root.slice(0, 2)
  return 'file:///' + drive + root.slice(2) + '/' + encodedPath
}
