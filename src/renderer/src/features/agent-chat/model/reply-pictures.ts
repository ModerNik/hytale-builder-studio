/**
 * The workspace path of a picture an assistant put in its reply, or null when the app cannot show it.
 * `src` comes from the Markdown parser, so it is percent-encoded; agents write relative, absolute and file: paths.
 */
export function replyPicturePath(src: string | undefined): string | null {
  if (!src || /^(?!file:)[a-z][a-z\d+.-]+:/i.test(src)) return null
  let path: string
  try {
    path = decodeURIComponent(src).replaceAll('\\', '/').replace(/^\.\//, '')
  } catch {
    return null
  }
  if (!/\.(png|jpe?g|webp|gif)$/i.test(path) || path.split('/').includes('..')) return null
  // an absolute path may have a "builds" folder above the workspace, so the last one wins
  const render = path.startsWith('builds/')
    ? /^(builds\/.+?\/out\/.+)$/
    : /^.*\/(builds\/.+?\/out\/.+)$/
  return render.exec(path)?.[1] ?? null
}

/** Holds back a picture whose Markdown is still arriving, so its path never flashes as text. */
export const withoutOpenPicture = (text: string): string =>
  text.replace(/!\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/, '')
