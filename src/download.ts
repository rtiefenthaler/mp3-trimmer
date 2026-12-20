/**
 * Saves a Blob through the browser's normal download. The Blob can reference
 * slices of the original file, so a large export is streamed from disk.
 */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.style.display = 'none'
  document.body.append(a)
  a.click()
  a.remove()
  // Revoking too early can cut a large download short, notably in Safari.
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
}
