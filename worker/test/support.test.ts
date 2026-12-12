import { describe, expect, it } from 'vitest'
import { REFUND_DAYS } from '../src/refunds'
import { REPLIES_PER_DAY, handleSupportEmail, ownWords, senderVerified } from '../src/support'
import { hashEmail } from '../src/token'
import { SECRET, T0, world } from './fakes'

const DAY = 86_400_000
const BUYER = 'zi@gmail.com'
const AIDEN = 'owner@example.com'
const CF_PASS = 'mx.cloudflare.net; dkim=pass header.d=gmail.com; spf=pass smtp.mailfrom=gmail.com; dmarc=pass header.from=gmail.com'

function mime(o: { from?: string; subject?: string; body?: string; auth?: string | null; extra?: string[] } = {}): string {
  const lines = [
    ...(o.auth === null ? [] : [`Authentication-Results: ${o.auth ?? CF_PASS}`]),
    `From: Zi Chen <${o.from ?? BUYER}>`,
    'To: support@getreelstudio.com',
    `Subject: ${o.subject ?? 'Refund Request'}`,
    'Message-ID: <abc@mail.gmail.com>',
    ...(o.extra ?? []),
    'Content-Type: text/plain; charset=utf-8',
    '',
    o.body ?? 'Hello, please refund me, the product did not work for me.'
  ]
  return lines.join('\r\n')
}

interface Fake {
  message: ForwardableEmailMessage
  replies: { subject: string; text: string }[]
  forwards: string[]
}
function message(raw: string, opts: { replyFails?: boolean } = {}): Fake {
  const f: Fake = { replies: [], forwards: [], message: null as unknown as ForwardableEmailMessage }
  f.message = {
    from: BUYER,
    to: 'support@getreelstudio.com',
    raw: new Response(raw).body!,
    rawSize: raw.length,
    headers: new Headers(),
    setReject: () => {},
    forward: async (to: string) => (f.forwards.push(to), { messageId: 'f' }),
    reply: async (m: { subject: string; text: string }) => {
      if (opts.replyFails) throw new Error('E_DMARC')
      f.replies.push(m)
      return { messageId: 'r' }
    }
  } as unknown as ForwardableEmailMessage
  return f
}

type Sub = { id: string; status: string }
type Charge = { id: string; amount: number; amount_refunded: number; currency: string; created: number; status: string; paid: boolean; refunded: boolean; disputed?: boolean }
function stripe(state: { customers?: Record<string, string[]>; subs?: Record<string, Sub[]>; charges?: Record<string, Charge[]>; fail?: string }) {
  const calls: string[] = []
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url.pathname}${method === 'POST' ? ` ${init?.body} key=${(init?.headers as Record<string, string>)['Idempotency-Key']}` : ''}`)
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 })
    if (state.fail && url.pathname.startsWith(state.fail)) return new Response(JSON.stringify({ error: { code: 'api_error' } }), { status: 500 })
    if (url.pathname === '/v1/customers') return ok({ data: (state.customers?.[url.searchParams.get('email')!] ?? []).map((id) => ({ id })) })
    if (url.pathname === '/v1/subscriptions') return ok({ data: state.subs?.[url.searchParams.get('customer')!] ?? [] })
    if (url.pathname.startsWith('/v1/subscriptions/') && method === 'DELETE') {
      const id = url.pathname.split('/').pop()!
      for (const list of Object.values(state.subs ?? {})) for (const s of list) if (s.id === id) s.status = 'canceled'
      return ok({ id, status: 'canceled' })
    }
    if (url.pathname === '/v1/charges') return ok({ data: state.charges?.[url.searchParams.get('customer')!] ?? [] })
    if (url.pathname === '/v1/refunds' && method === 'POST') {
      const id = new URLSearchParams(String(init?.body)).get('charge')
      for (const list of Object.values(state.charges ?? {})) for (const c of list) if (c.id === id) (c.refunded = true), (c.amount_refunded = c.amount)
      return ok({ id: 're_1', status: 'succeeded' })
    }
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  return { calls, fetchFn }
}

const charge = (id: string, daysAgo: number, over: Partial<Charge> = {}): Charge => ({ id, amount: 2000, amount_refunded: 0, currency: 'usd', created: Math.floor((T0 - daysAgo * DAY) / 1000), status: 'succeeded', paid: true, refunded: false, ...over })

function setup(over: { email?: boolean; refundKey?: boolean } = {}) {
  const w = world({ email: over.email ?? true })
  w.env.SUPPORT_FORWARD_TO = AIDEN
  if (over.refundKey !== false) w.env.STRIPE_REFUND_KEY = 'rk_test_refunds_fake_key_000000'
  return w
}
const run = (w: ReturnType<typeof setup>, f: Fake, s: ReturnType<typeof stripe>) => handleSupportEmail(f.message, w.env, { fetch: s.fetchFn, now: () => w.now })
type Sent = { to: string; subject: string; text: string; replyTo?: string }

describe('the support mailbox: a refund request', () => {
  it('refunds the newest payment, cancels the subscription, replies in the thread and tells Aiden', async () => {
    const w = setup()
    const s = stripe({ customers: { [BUYER]: ['cus_1'] }, subs: { cus_1: [{ id: 'sub_1', status: 'active' }] }, charges: { cus_1: [charge('ch_old', 31), charge('ch_new', 1)] } })
    const f = message(mime())
    await run(w, f, s)
    expect(s.calls).toContain('DELETE /v1/subscriptions/sub_1')
    expect(s.calls.filter((c) => c.startsWith('POST /v1/refunds'))).toEqual(['POST /v1/refunds charge=ch_new&reason=requested_by_customer key=support-refund-ch_new'])
    expect(f.replies.length).toBe(1)
    expect(f.replies[0].subject).toBe('Re: Refund Request')
    expect(f.replies[0].text).toContain('Hi Zi,')
    expect(f.replies[0].text).toContain("We've refunded your $20.00 payment from October 29 in full and cancelled your Reel Studio subscription")
    expect(f.replies[0].text).toContain('Is there anything else we can help with?')
    expect(f.replies[0].text).not.toContain('—')
    const sent = w.emails as Sent[]
    expect(sent.length).toBe(1)
    expect(sent[0].to).toBe(AIDEN)
    expect(sent[0].replyTo).toBe(BUYER)
    expect(sent[0].subject).toBe('[Refunded $20.00] Refund Request')
    expect(sent[0].text).toContain('the product did not work')
    expect(f.forwards).toEqual([])
  })

  it('a second request never refunds an older month: newest already refunded, nothing live, no reply', async () => {
    const w = setup()
    const s = stripe({ customers: { [BUYER]: ['cus_1'] }, subs: { cus_1: [{ id: 'sub_1', status: 'canceled' }] }, charges: { cus_1: [charge('ch_old', 31), charge('ch_new', 1, { refunded: true, amount_refunded: 2000 })] } })
    const f = message(mime({ subject: 'Re: Refund Request', body: 'thanks! did the refund go through?' }))
    await run(w, f, s)
    expect(s.calls.some((c) => c.startsWith('POST'))).toBe(false)
    expect(f.replies.length).toBe(0)
    expect((w.emails as Sent[])[0].subject).toBe('[Needs you] Re: Refund Request')
  })

  it('a buyer found only through the purchase record (one-time payment, no Stripe customer) is refunded by its payment', async () => {
    const w = setup()
    w.kv.store.set(`email:${await hashEmail(SECRET, BUYER)}`, 'cs_live_x')
    w.kv.store.set('sess:cs_live_x', JSON.stringify({ sid: 'cs_live_x', plan: 'once', emailHash: null, customer: null, paymentIntent: 'pi_12345678', created: 0, recordedAt: 0, source: 'webhook' }))
    const s = stripe({})
    const ch = charge('ch_pi', 3, { amount: 9900 })
    const base = s.fetchFn
    const fetchFn = (async (i: RequestInfo | URL, init?: RequestInit) => (String(i).includes('/payment_intents/pi_12345678') ? new Response(JSON.stringify({ id: 'pi_12345678', latest_charge: ch })) : base(i, init))) as typeof fetch
    const f = message(mime())
    await handleSupportEmail(f.message, w.env, { fetch: fetchFn, now: () => w.now })
    expect(s.calls).toContain('POST /v1/refunds charge=ch_pi&reason=requested_by_customer key=support-refund-ch_pi')
    expect(f.replies[0].text).toContain('$99.00 payment')
  })

  it(`a payment older than ${REFUND_DAYS} days: cancels, leaves the refund to a person`, async () => {
    const w = setup()
    const s = stripe({ customers: { [BUYER]: ['cus_1'] }, subs: { cus_1: [{ id: 'sub_1', status: 'active' }] }, charges: { cus_1: [charge('ch_1', REFUND_DAYS + 1)] } })
    const f = message(mime())
    await run(w, f, s)
    expect(s.calls).toContain('DELETE /v1/subscriptions/sub_1')
    expect(s.calls.some((c) => c.startsWith('POST'))).toBe(false)
    expect(f.replies[0].text).toContain('A person will look at the refund')
    expect((w.emails as Sent[])[0].subject).toMatch(/^\[Needs you\]/)
  })

  it('an unverified sender (no DMARC pass) moves no money: holding reply, Aiden decides', async () => {
    for (const auth of [null, 'mx.cloudflare.net; spf=softfail; dmarc=fail header.from=gmail.com', 'evil.example; dmarc=pass header.from=gmail.com']) {
      const w = setup()
      const s = stripe({ customers: { [BUYER]: ['cus_1'] }, charges: { cus_1: [charge('ch_1', 1)] } })
      const f = message(mime({ auth }))
      await run(w, f, s)
      expect(s.calls).toEqual([])
      expect(f.replies[0].text).toContain('a person will finish it within one business day')
      expect((w.emails as Sent[])[0].text).toContain('Sender not verified')
    }
  })

  it('no purchase under that address: asks for the address they paid with', async () => {
    const w = setup()
    const f = message(mime())
    await run(w, f, stripe({}))
    expect(f.replies[0].text).toContain("We couldn't find a Reel Studio purchase under zi@gmail.com")
  })

  it('Stripe failing: holding reply, Aiden is told which step failed', async () => {
    const w = setup()
    const f = message(mime())
    await run(w, f, stripe({ customers: { [BUYER]: ['cus_1'] }, subs: { cus_1: [{ id: 'sub_1', status: 'active' }] }, fail: '/v1/subscriptions/' }))
    expect(f.replies[0].text).toContain('a person will finish it')
    expect((w.emails as Sent[])[0].text).toContain('Stripe failed (cancel subscription: 500 api_error)')
  })

  it('when the in-thread reply is refused, the reply goes out as a new email', async () => {
    const w = setup()
    const f = message(mime(), { replyFails: true })
    await run(w, f, stripe({ customers: { [BUYER]: ['cus_1'] }, charges: { cus_1: [charge('ch_1', 1)] } }))
    const sent = w.emails as Sent[]
    expect(sent[0].to).toBe(BUYER)
    expect(sent[0].text).toContain("We've refunded your $20.00 payment")
    expect(sent[1].to).toBe(AIDEN)
  })

  it(`replies to one sender at most ${REPLIES_PER_DAY} times a day`, async () => {
    const w = setup()
    const s = stripe({})
    let replies = 0
    for (let i = 0; i < REPLIES_PER_DAY + 2; i++) {
      const f = message(mime())
      await run(w, f, s)
      replies += f.replies.length
    }
    expect(replies).toBe(REPLIES_PER_DAY)
  })
})

describe('the support mailbox: everything else', () => {
  it('a message that is not about refunds is forwarded untouched, with no reply and no Stripe call', async () => {
    const w = setup()
    const s = stripe({})
    const f = message(mime({ subject: 'Instagram Reel collaboration', body: "Hi, I'm winnie, I'd love to collaborate." }))
    await run(w, f, s)
    expect(f.forwards).toEqual([AIDEN])
    expect(f.replies).toEqual([])
    expect(s.calls).toEqual([])
  })
  it('automatic mail and mailing lists are forwarded, never answered', async () => {
    for (const extra of [['Auto-Submitted: auto-replied'], ['Precedence: bulk'], ['List-Unsubscribe: <mailto:x@y.z>']]) {
      const w = setup()
      const f = message(mime({ extra }))
      await run(w, f, stripe({}))
      expect(f.forwards).toEqual([AIDEN])
      expect(f.replies).toEqual([])
    }
  })
  it('the word "refund" only in the quoted earlier message does not count', async () => {
    const w = setup()
    const f = message(mime({ subject: 'Re: hello', body: 'Thanks so much!\r\n\r\nOn Fri, Dec 12, 2026 at 10:41 PM Reel Studio Support <support@getreelstudio.com> wrote:\r\n> We refunded your payment' }))
    await run(w, f, stripe({}))
    expect(f.forwards).toEqual([AIDEN])
    expect(f.replies).toEqual([])
  })
})

describe('reading the message', () => {
  it('only Cloudflare’s own first Authentication-Results counts', () => {
    expect(senderVerified([{ key: 'authentication-results', value: CF_PASS }], BUYER)).toBe(true)
    expect(senderVerified([{ key: 'authentication-results', value: 'mx.cloudflare.net; dmarc=pass header.from=evil.com' }], BUYER)).toBe(false)
    expect(senderVerified([{ key: 'authentication-results', value: 'mx.cloudflare.net; dmarc=none' }, { key: 'authentication-results', value: CF_PASS }], BUYER)).toBe(false)
  })
  it('drops quoted lines and the earlier message', () => {
    expect(ownWords('cancel please\n\nOn Mon, Dec 1, 2026 at 9:00 AM\nSomeone <a@b.c> wrote:\n> old')).toBe('cancel please\n')
  })
})
