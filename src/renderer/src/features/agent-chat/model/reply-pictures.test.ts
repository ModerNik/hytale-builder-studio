import { describe, expect, it } from 'vitest'
import { replyPicturePath, withoutOpenPicture } from './reply-pictures'

describe('replyPicturePath', () => {
  const path = 'builds/end/out/concept_A/iso_ne.png'
  it.each([
    path,
    `./${path}`,
    `D:/my%20ws/${path}`,
    `D:%5Cws%5C${path.replaceAll('/', '%5C')}`,
    `file:///D:/ws/${path}`,
    `/home/me/builds/ws/${path}`,
    `/home/me/builds/x/out/ws/${path}`
  ])('reads %s', (src) => expect(replyPicturePath(src)).toBe(path))
  it('reads renders of nested builds', () => {
    const nested = 'builds/_archive/end/out/iso_ne.png'
    expect(replyPicturePath(nested)).toBe(nested)
  })
  it.each([
    undefined,
    '',
    `https://example.com/${path}`,
    'data:image/png,x',
    'builds/end/out/%E0%A4%A.png',
    'builds/end/out/../../secret.png',
    'builds/end/out/%2e%2e/%2E%2E/secret.png',
    'builds/end/out/..%5C..%5Csecret.png',
    'builds/../out/secret/out/a.png',
    'file:///D:/ws/builds/end/out/../../../secret.png',
    'build://repo/secret.png',
    '//server/share/secret.png',
    'builds/end/build.py',
    'builds/end/out/v1.prefab.json',
    'src/logo.png'
  ])('leaves out %s', (src) => expect(replyPicturePath(src)).toBeNull())
})

describe('withoutOpenPicture', () => {
  it('holds back only an unfinished picture at the end', () => {
    const done = 'Two roofs:\n![A](builds/a/out/a.png)'
    for (const open of ['![', '![B: tall', '![B]', '![B](builds/a/ou'])
      expect(withoutOpenPicture(`${done}\n${open}`)).toBe(`${done}\n`)
    expect(withoutOpenPicture(done)).toBe(done)
    expect(withoutOpenPicture('Done! [see](a')).toBe('Done! [see](a')
  })
})
