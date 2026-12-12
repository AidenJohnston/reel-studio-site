// Refund and cancel for one buyer, found by email. Used by the support mailbox (src/support.ts) when a buyer asks
// for a refund. Its own restricted key (STRIPE_REFUND_KEY): Customers read, Charges read, PaymentIntents read,
// Subscriptions write, Refunds write. The download key (STRIPE_SECRET_KEY) stays read-only.
//
// The rule (Aiden, 2026-12-12: "if they ask for a refund we'll refund them"): every live subscription is cancelled
// at once, and the buyer's newest payment is refunded in full if it is younger than REFUND_DAYS. Only the newest
// payment, so asking again never drains older months. An older payment, a disputed one or any Stripe error is left
// for a person.
import { STRIPE_API } from './stripe'

export const REFUND_DAYS = 60
const LIVE = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'])
const ID = /^[A-Za-z0-9_]{3,255}$/

export interface Charge {
  id: string
  amount: number
  amount_refunded: number
  currency: string
  created: number
  status: string
  paid: boolean
  refunded: boolean
  disputed?: boolean
}

export type RefundOutcome =
  | { kind: 'none' }
  | {
      kind: 'done'
      cancelled: string[]
      refund: { status: 'refunded'; amount: number; currency: string; paidAt: number } | { status: 'already'; amount: number; currency: string; paidAt: number } | { status: 'too old'; amount: number; currency: string; paidAt: number } | { status: 'disputed' } | { status: 'no payment' }
    }
  | { kind: 'error'; step: string }

class StripeFailed extends Error {
  constructor(readonly step: string) {
    super(step)
  }
}

export function stripeClient(fetchFn: typeof fetch, key: string) {
  const call = async (step: string, method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string> = {}, idempotencyKey?: string): Promise<any> => {
    const qs = new URLSearchParams(params).toString()
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` }
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded'
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    let res: Response
    try {
      res = await fetchFn(`${STRIPE_API}${path}${method !== 'POST' && qs ? `?${qs}` : ''}`, { method, headers, body: method === 'POST' ? qs : undefined, signal: AbortSignal.timeout(10_000) })
    } catch {
      throw new StripeFailed(`${step}: no answer`)
    }
    let body: any = null
    try {
      body = await res.json()
    } catch {}
    if (!res.ok) throw new StripeFailed(`${step}: ${res.status}${body?.error?.code ? ` ${body.error.code}` : ''}`)
    return body
  }
  return {
    customersByEmail: async (email: string): Promise<string[]> => {
      const r = await call('find customer', 'GET', '/customers', { email, limit: '10' })
      return (r?.data ?? []).map((c: any) => c?.id).filter((id: unknown) => typeof id === 'string' && ID.test(id))
    },
    subscriptions: async (customer: string): Promise<{ id: string; status: string }[]> => {
      const r = await call('list subscriptions', 'GET', '/subscriptions', { customer, status: 'all', limit: '20' })
      return (r?.data ?? []).filter((s: any) => typeof s?.id === 'string' && ID.test(s.id) && typeof s.status === 'string')
    },
    cancel: async (id: string): Promise<void> => {
      await call('cancel subscription', 'DELETE', `/subscriptions/${encodeURIComponent(id)}`)
    },
    charges: async (customer: string): Promise<Charge[]> => {
      const r = await call('list payments', 'GET', '/charges', { customer, limit: '20' })
      return r?.data ?? []
    },
    paymentCharge: async (pi: string): Promise<Charge | null> => {
      const r = await call('find payment', 'GET', `/payment_intents/${encodeURIComponent(pi)}`, { 'expand[]': 'latest_charge' })
      return r?.latest_charge && typeof r.latest_charge === 'object' ? r.latest_charge : null
    },
    refund: async (charge: string): Promise<void> => {
      await call('refund', 'POST', '/refunds', { charge, reason: 'requested_by_customer' }, `support-refund-${charge}`)
    }
  }
}

export type StripeClient = ReturnType<typeof stripeClient>

/** Cancel every live subscription and refund the newest payment, for the buyer behind these Stripe ids. */
export async function refundAndCancel(stripe: StripeClient, who: { email: string; customers: string[]; paymentIntents: string[] }, nowMs: number): Promise<RefundOutcome> {
  try {
    const customers = new Set(who.customers)
    for (const c of await stripe.customersByEmail(who.email)) customers.add(c)
    const charges: Charge[] = []
    const cancelled: string[] = []
    for (const c of customers) {
      for (const s of await stripe.subscriptions(c)) {
        if (!LIVE.has(s.status)) continue
        await stripe.cancel(s.id)
        cancelled.push(s.id)
      }
      charges.push(...(await stripe.charges(c)))
    }
    for (const pi of who.paymentIntents) {
      const ch = await stripe.paymentCharge(pi)
      if (ch && !charges.some((x) => x.id === ch.id)) charges.push(ch)
    }
    if (customers.size === 0 && charges.length === 0) return { kind: 'none' }
    const paid = charges.filter((c) => c && typeof c.id === 'string' && c.paid && c.status === 'succeeded' && c.amount > 0).sort((a, b) => b.created - a.created)
    const newest = paid[0]
    if (!newest) return cancelled.length ? { kind: 'done', cancelled, refund: { status: 'no payment' } } : { kind: 'none' }
    const money = { amount: newest.amount, currency: newest.currency, paidAt: newest.created * 1000 }
    if (newest.refunded || newest.amount_refunded >= newest.amount) return { kind: 'done', cancelled, refund: { status: 'already', ...money } }
    if (newest.disputed) return { kind: 'done', cancelled, refund: { status: 'disputed' } }
    if (nowMs - money.paidAt > REFUND_DAYS * 86_400_000) return { kind: 'done', cancelled, refund: { status: 'too old', ...money } }
    await stripe.refund(newest.id)
    return { kind: 'done', cancelled, refund: { status: 'refunded', amount: newest.amount - newest.amount_refunded, currency: newest.currency, paidAt: money.paidAt } }
  } catch (e) {
    if (e instanceof StripeFailed) return { kind: 'error', step: e.step }
    throw e
  }
}
