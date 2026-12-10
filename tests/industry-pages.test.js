import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

// /loyalty-program/<industry> landing pages (2026-11-22 pilots, 2026-12-09 round 2). How to add one:
// docs/templates/loyalty-program-page.md. Add the slug here too.
// `ai` is the industry the live signup analysis returned for the page's own sample on 2026-12-09.
// The generator gets that industry, not '', whenever the AI is up: nail-salon's sample came back
// "health", which used to drop the niche and build a generic wellness app.
const PAGES = [
  { slug: 'coffee-shop', niche: 'coffee', ai: 'food' },
  { slug: 'barbershop', niche: 'barber', ai: 'service' },
  { slug: 'nail-salon', niche: 'nails', ai: 'health' },
  { slug: 'hair-salon', niche: 'salon', ai: 'health' },
  { slug: 'bakery', niche: 'bakery', ai: 'food' },
  { slug: 'car-wash', niche: 'carwash', ai: 'service' },
]

// The two search pages at the root (2026-12-09): same shell, head rules and generator, no niche.
const ROOT_PAGES = ['digital-punch-card', 'how-to-make-a-loyalty-app']

const root = path.resolve(__dirname, '..')
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8')

let AppConfigFallback
beforeAll(() => {
  const ctx = { window: {}, console }
  vm.createContext(ctx)
  for (const f of ['app/app-templates-library.js', 'app/app-config-fallback.js']) {
    vm.runInContext(read(f), ctx, { filename: f })
  }
  AppConfigFallback = ctx.window.AppConfigFallback
})

function parse(slug) {
  const doc = new DOMParser().parseFromString(read(`loyalty-program/${slug}.html`), 'text/html')
  return doc
}

const parseFile = (f) => new DOMParser().parseFromString(read(f), 'text/html')

// The visible FAQ and the FAQPage JSON-LD, question and answer, word for word.
function expectFaqMatches(doc, url) {
  const blocks = [...doc.querySelectorAll('script[type="application/ld+json"]')].map(s => JSON.parse(s.textContent))
  const faq = blocks.find(b => b['@type'] === 'FAQPage')
  expect(faq, 'no FAQPage block').toBeTruthy()
  expect(faq.url).toBe(url)
  const visible = [...doc.querySelectorAll('.industry-faq h3')].map(h => ({
    q: h.textContent.trim(),
    a: h.nextElementSibling.textContent.trim(),
  }))
  expect(faq.mainEntity.map(q => q.name)).toEqual(visible.map(v => v.q))
  expect(faq.mainEntity.map(q => q.acceptedAnswer.text)).toEqual(visible.map(v => v.a))
  expect(visible.length).toBeGreaterThanOrEqual(3)
  for (const q of faq.mainEntity) expect(q.acceptedAnswer.text.length).toBeGreaterThan(60)
  const crumbs = blocks.find(b => b['@type'] === 'BreadcrumbList')
  expect(crumbs.itemListElement.at(-1).item).toBe(url)
}

function expectHead(doc, url) {
  expect(doc.querySelectorAll('h1')).toHaveLength(1)
  const title = doc.querySelector('title').textContent
  expect(title.length, title).toBeLessThanOrEqual(60)
  const desc = doc.querySelector('meta[name="description"]').getAttribute('content')
  expect(desc.length, desc).toBeLessThanOrEqual(155)
  expect(desc.length).toBeGreaterThan(80)
  expect(doc.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(url)
  expect(doc.querySelector('meta[property="og:url"]').getAttribute('content')).toBe(url)
}

function expectNoSkippedHeadings(doc) {
  const levels = [...doc.querySelectorAll('main h1, main h2, main h3, main h4')].map(h => Number(h.tagName[1]))
  for (let i = 1; i < levels.length; i++) {
    expect(levels[i] - levels[i - 1], `h${levels[i - 1]} -> h${levels[i]}`).toBeLessThanOrEqual(1)
  }
}

function expectRouted(path, file) {
  const toml = read('netlify.toml')
  const rule = toml.indexOf(`from = "${path}"\n`)
  expect(rule, path).toBeGreaterThan(-1)
  expect(toml.slice(rule, rule + 120)).toContain(`to = "${file}"`)
  expect(rule).toBeLessThan(toml.indexOf('from = "/*"\n  to = "/404.html"'))
  expect(read('sitemap.xml')).toContain(`<loc>https://royaltyapp.ai${path}</loc>`)
  expect(read('scripts/generate-sitemap.mjs')).toContain(`loc: '${path}'`)
}

describe.each(PAGES)('/loyalty-program/$slug', ({ slug, niche, ai }) => {
  const url = `https://royaltyapp.ai/loyalty-program/${slug}`

  it('has one H1, a short title and description, and a clean canonical', () => {
    expectHead(parse(slug), url)
  })

  it('headings never skip a level', () => {
    expectNoSkippedHeadings(parse(slug))
  })

  it('FAQPage JSON-LD parses and matches the visible FAQ word for word', () => {
    expectFaqMatches(parse(slug), url)
  })

  it('the generator form sends a capped, attributed prompt to the homepage hero', () => {
    const form = parse(slug).querySelector('form.industry-generator')
    expect(form.getAttribute('action')).toBe('/')
    expect(form.getAttribute('method')).toBe('get')
    expect(form.dataset.industry).toBe(slug)
    const ta = form.querySelector('textarea[name="prompt"]')
    expect(ta.getAttribute('maxlength')).toBe('500')
    expect(ta.textContent.length).toBeLessThanOrEqual(500)
    expect(form.querySelector('input[type="hidden"][name="from"]').value).toBe(`industry-${slug}`)
    // The sample must survive the generator's own reading of it.
    expect(AppConfigFallback.guessName(ta.textContent)).not.toBe('')
    expect(AppConfigFallback.detectNiche(ta.textContent).key).toBe(niche)
  })

  it.each(['', ai])('quotes the same rewards the generator builds from its sample (AI industry %j)', (industry) => {
    const doc = parse(slug)
    const sample = doc.querySelector('textarea[name="prompt"]').textContent
    const cfg = AppConfigFallback.build({ prompt: sample, industry, businessName: AppConfigFallback.guessName(sample) })
    const onPage = [...doc.querySelectorAll('.reward-ladder .reward-name')].map(n => n.textContent.trim())
    const cost = [...doc.querySelectorAll('.reward-ladder .reward-cost')].map(n => n.textContent)
    expect(onPage.length).toBeGreaterThanOrEqual(4)
    for (const r of cfg.rewards) {
      const i = onPage.indexOf(r.name)
      expect(i, `${r.name} is in the app but not on the page`).toBeGreaterThanOrEqual(0)
      const visits = r.pointsCost / cfg.pointsPerScan
      expect(cost[i], `${r.name}`).toContain(`${visits} visits`)
    }
    const tierNames = [...doc.querySelectorAll('.tier-card h3')].map(h => h.textContent.trim())
    expect(tierNames).toEqual(cfg.tiers.map(t => t.name))
  })

  it('is routed, listed in the sitemap, and linked from the other industry pages and both root pages', () => {
    expectRouted(`/loyalty-program/${slug}`, `/loyalty-program/${slug}.html`)
    for (const other of PAGES.filter(p => p.slug !== slug)) {
      expect(parse(other.slug).querySelector(`.industry-more a[href="/loyalty-program/${slug}"]`), other.slug).toBeTruthy()
    }
    for (const root of ROOT_PAGES) {
      expect(parseFile(`${root}.html`).querySelector(`.industry-more a[href="/loyalty-program/${slug}"]`), root).toBeTruthy()
    }
  })

  it('loads only same-origin scripts (CSP) and no gradients', () => {
    const html = read(`loyalty-program/${slug}.html`)
    for (const s of parse(slug).querySelectorAll('script[src]')) {
      expect(s.getAttribute('src').startsWith('/'), s.getAttribute('src')).toBe(true)
    }
    expect(html).not.toMatch(/gradient\(/)
    expect(read('loyalty-program/industry.css')).not.toMatch(/gradient\(/)
  })
})

describe.each(ROOT_PAGES)('/%s', (slug) => {
  const url = `https://royaltyapp.ai/${slug}`
  const doc = () => parseFile(`${slug}.html`)

  it('follows the head rules', () => {
    expectHead(doc(), url)
    expectNoSkippedHeadings(doc())
  })

  it('FAQPage JSON-LD matches the visible FAQ word for word', () => {
    expectFaqMatches(doc(), url)
  })

  it('has the generator form, attributed to this page', () => {
    const form = doc().querySelector('form.industry-generator')
    expect(form.getAttribute('action')).toBe('/')
    expect(form.getAttribute('method')).toBe('get')
    const ta = form.querySelector('textarea[name="prompt"]')
    expect(ta.getAttribute('maxlength')).toBe('500')
    expect(form.querySelector('input[type="hidden"][name="from"]').value).toBe(slug)
    expect(AppConfigFallback.guessName(ta.textContent)).not.toBe('')
    // A generic sample: no trade keyword pulls in a niche's rewards by accident
    // ("grooming salon" once read as a hair salon).
    expect(AppConfigFallback.detectNiche(ta.textContent)).toBeNull()
  })

  it('is routed, in the sitemap, and linked from every industry page', () => {
    expectRouted(`/${slug}`, `/${slug}.html`)
    for (const p of PAGES) {
      expect(parse(p.slug).querySelector(`.industry-more a[href="/${slug}"]`), p.slug).toBeTruthy()
    }
  })

  it('claims only what the product does', () => {
    const text = doc().querySelector('main').textContent.toLowerCase()
    // Royalty never links payment cards: a sentence that names both must be a denial.
    expect(text).not.toMatch(/card-linked/)
    for (const sentence of text.split(/(?<=[.?!])\s+/)) {
      if (sentence.includes('royalty') && sentence.includes('payment card')) {
        expect(sentence, sentence).toMatch(/royalty (?:doesn.t|does not|never|can.t|won.t) link/)
      }
    }
    expect(text).not.toMatch(/double points/)
    for (const s of doc().querySelectorAll('script[src]')) expect(s.getAttribute('src').startsWith('/')).toBe(true)
    expect(read(`${slug}.html`)).not.toMatch(/gradient\(/)
  })
})

// The homepage half of the hand-off: script.js reads ?prompt= into the hero.
describe('script.js HERO_URL_PROMPT', () => {
  const src = read('script.js')
  const start = src.indexOf('const HERO_URL_PROMPT = (function () {')
  const end = src.indexOf('})();', start) + '})();'.length
  const block = src.slice(start, end)

  function run(search) {
    const calls = []
    const ctx = {
      URLSearchParams,
      window: { location: { search, pathname: '/', hash: '' } },
      history: { state: null, replaceState: (_s, _t, u) => calls.push(u) },
    }
    vm.createContext(ctx)
    vm.runInContext(block + '\nthis.__out = HERO_URL_PROMPT;', ctx)
    return { out: ctx.__out, calls }
  }

  it('was found in script.js', () => {
    expect(start).toBeGreaterThan(-1)
    expect(block).toContain('slice(0, 500)')
  })

  it('reads the prompt, strips it from the URL and keeps a sanitised from', () => {
    const { out, calls } = run('?prompt=' + encodeURIComponent('I run a barbershop called Fade Factory.') + '&from=industry-barbershop')
    expect(out).toEqual({ value: 'I run a barbershop called Fade Factory.', from: 'industry-barbershop' })
    expect(calls).toEqual(['/?from=industry-barbershop'])
  })

  it('caps the prompt at 500 characters and drops junk in from', () => {
    const { out } = run('?prompt=' + 'a'.repeat(900) + '&from=' + encodeURIComponent('<img src=x>'))
    expect(out.value).toHaveLength(500)
    expect(out.from).toBe('imgsrcx')
  })

  it('does nothing without a prompt', () => {
    const { out, calls } = run('?from=industry-barbershop')
    expect(out).toBeNull()
    expect(calls).toEqual([])
  })
})
