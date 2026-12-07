import { createHash } from 'node:crypto'
import { constants, copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The two builds share directories, but must never overwrite another asset.
function copyDist(source, destination, exclude = []) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (exclude.includes(entry.name)) continue
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) copyDist(from, to)
    else if (entry.isFile()) copyFileSync(from, to, constants.COPYFILE_EXCL)
    else throw new Error(`Unexpected build artifact: ${from}`)
  }
}

function readEntry(dir, root) {
  const html = readFileSync(join(dir, 'index.html'), 'utf8')
  const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1]
  const body = html.match(/<body>([\s\S]*?)<\/body>/i)?.[1]
  if (!head || !body?.includes(`id="${root}"`) || !head.includes('<script type="module"') || /<script\b/i.test(body)) {
    throw new Error(`Unexpected Vite HTML entry: ${dir}`)
  }
  // Keep document metadata (including the favicon the Go server can replace)
  // outside the templates. All app-specific resources stay inert until selected.
  const resources = /<script\b[^>]*>[\s\S]*?<\/script>|<link\b(?!\s+rel="icon")[^>]*>/gi
  return {
    metadata: head.replace(resources, '').trim(),
    resources: head.match(resources)?.join('\n') ?? '',
    body: body.trim(),
  }
}

export function assemble(legacy, portal, dist) {
  const a = readEntry(legacy, 'app')
  const b = readEntry(portal, 'root')
  // `/logo.svg` is a shared public URL hardcoded in both apps. Use the portal
  // default; configured site branding is still injected by the Go server.
  copyDist(legacy, dist, ['index.html', 'logo.svg'])
  copyDist(portal, dist, ['index.html'])
  const entry = readFileSync(new URL('./entry.mjs', import.meta.url))
  const hash = createHash('sha256').update(entry).digest('base64url').slice(0, 8)
  const asset = `frontend-entry-${hash}.js`
  writeFileSync(join(dist, 'assets', asset), entry)
  writeFileSync(join(dist, 'index.html'), `<!doctype html>
<html lang="zh-CN">
<head>
${b.metadata}
<script id="release-entry" type="module" nonce="__CSP_NONCE_VALUE__" src="/assets/${asset}"></script>
</head>
<body>
<template id="release-portal-head">${b.resources}</template>
<template id="release-portal-body">${b.body}</template>
<template id="release-legacy-head">${a.resources}</template>
<template id="release-legacy-body">${a.body}</template>
<noscript>JavaScript is required to open this site.</noscript>
</body>
</html>
`)
}
