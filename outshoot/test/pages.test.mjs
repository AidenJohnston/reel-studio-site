import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import outshoot from '../site-worker.js'
import getreelstudio from '../../site-worker.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ORIGIN = 'https://outshoot.studio'
const PAGES = readdirSync(ROOT).filter((f) => f.endsWith('.html'))
const html = (file) => readFileSync(join(ROOT, file), 'utf8')
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const attrs = (source, name) => [...source.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((m) => m[1])

function fileFor(pathname) {
  if (pathname === '/') return 'index.html'
  const clean = pathname.replace(/^\//, '')
  if (existsSync(join(ROOT, `${clean}.html`))) return `${clean}.html`
  if (existsSync(join(ROOT, clean))) return clean
  return null
}

test('the four pages Apple and the app link to exist', () => {
  for (const file of ['index.html', 'support.html', 'terms.html', 'privacy.html']) {
    assert.ok(PAGES.includes(file), `${file} is missing`)
  }
})

test('the open-source licenses page exists, says which app version it lists, and every page links to it', () => {
  assert.ok(PAGES.includes('licenses.html'), 'licenses.html is missing')
  const text = html('licenses.html').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  assert.match(text, /App: Outshoot for iPhone, version \d+\.\d+\.\d+ List made: \d{4}-\d{2}-\d{2}/)
  assert.match(text, /react-native \d/)
  for (const page of PAGES) {
    const footer = html(page).match(/<footer[\s\S]*<\/footer>/)?.[0] ?? ''
    assert.match(footer, /href="\/licenses"/, `${page} has no footer link to the licenses page`)
  }
})

test('every link and stylesheet on every page resolves, and every #anchor exists', () => {
  const external = new Set()
  for (const page of PAGES) {
    const source = html(page)
    for (const target of [...attrs(source, 'href'), ...attrs(source, 'src')]) {
      if (target.startsWith('mailto:')) {
        assert.match(target, /^mailto:[^@\s]+@[^@\s]+\.[a-z]+$/i, `${page}: ${target}`)
        assert.doesNotMatch(target, /getreelstudio\.com/, `${page}: ${target} is the desktop address`)
        continue
      }
      if (/^https?:/.test(target) && !target.startsWith(ORIGIN)) {
        if (page === 'licenses.html') assert.match(target, /^https:\/\/[^\s]+$/, `${page}: ${target}`)
        else external.add(target)
        continue
      }
      const url = new URL(target, `${ORIGIN}${page === 'index.html' ? '/' : `/${page.replace(/\.html$/, '')}`}`)
      const file = fileFor(url.pathname)
      assert.ok(file, `${page}: ${target} does not resolve`)
      if (url.hash) {
        assert.ok(attrs(html(file), 'id').includes(url.hash.slice(1)), `${page}: ${target} has no matching id`)
      }
    }
  }
  assert.deepEqual([...external].sort(), [
    'https://apps.apple.com/account/subscriptions',
    'https://getreelstudio.com/privacy',
    'https://link.com/terms#sold-through-link-terms',
    'https://link.com/terms/purchase-protections',
    'https://reportaproblem.apple.com',
  ])
})

test('the desktop support address appears nowhere', () => {
  for (const page of PAGES) assert.doesNotMatch(html(page), /@getreelstudio\.com/, page)
})

test('no page needs JavaScript', () => {
  for (const page of PAGES) assert.doesNotMatch(html(page), /<script|\son[a-z]+=/i, page)
})

test('no page has an em dash', () => {
  for (const page of PAGES) assert.doesNotMatch(html(page), /—|&mdash;|&#8212;/, page)
})

test('terms and privacy only describe what the iPhone app does today', () => {
  for (const page of ['terms.html', 'privacy.html']) {
    const text = html(page).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    assert.doesNotMatch(text, /Android|Google Play|Firebase|Sign in with (Apple|Google)|web application/i, page)
  }
})

test('the home, support and terms pages state the same three plans', () => {
  const plans = [
    ['Solo', '$149.99', '90 reels every 30 days'],
    ['Creator', '$399.99', '300 reels every 30 days'],
    ['Agency', '$999.99', '900 reels every 30 days, up to 40 in any 24 hours'],
  ]
  for (const page of ['index.html', 'support.html', 'terms.html']) {
    const text = html(page).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    for (const [name, price, reels] of plans) {
      const row = new RegExp(`${name} ${escape(price)}[^|]{0,20}? ${escape(reels)}`)
      assert.match(text, row, `${page}: ${name}`)
    }
    assert.doesNotMatch(text, /weekly|a week|7 reels|35 reels|extra reel/i, `${page} still has the old plans`)
  }
})

test('the privacy page describes the phone app: servers edit, 30 days, account deletion', () => {
  const text = html('privacy.html').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  assert.match(text, /our servers edit your video with the help of AI/)
  assert.match(text, /Video files are deleted 30 days after each one is made/)
  assert.match(text, /delete your account inside the App/)
  assert.doesNotMatch(text, /stays on your computer|runs on your computer/i)
})

test('getreelstudio.com/support sends people to outshoot.studio/support', async () => {
  const env = { ASSETS: { fetch: async () => new Response('page') } }
  for (const path of ['/support', '/support/', '/support.html']) {
    const res = await getreelstudio.fetch(new Request(`https://getreelstudio.com${path}`), env)
    assert.equal(res.status, 301, path)
    assert.equal(res.headers.get('location'), `${ORIGIN}/support`, path)
  }
  const other = await getreelstudio.fetch(new Request('https://getreelstudio.com/privacy'), env)
  assert.equal(other.status, 200)
})

test('outshoot.studio sends www and plain http to https://outshoot.studio and sets security headers', async () => {
  const env = { ASSETS: { fetch: async () => new Response('page') } }
  const www = await outshoot.fetch(new Request('https://www.outshoot.studio/terms?x=1'), env)
  assert.equal(www.status, 301)
  assert.equal(www.headers.get('location'), `${ORIGIN}/terms?x=1`)
  const http = await outshoot.fetch(new Request('http://outshoot.studio/privacy'), env)
  assert.equal(http.status, 301)
  assert.equal(http.headers.get('location'), `${ORIGIN}/privacy`)
  const ok = await outshoot.fetch(new Request(`${ORIGIN}/support`), env)
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('strict-transport-security') ?? '', /max-age/)
  assert.match(ok.headers.get('x-content-type-options') ?? '', /nosniff/)
})
