// The support mailbox. Email Routing sends support@getreelstudio.com to this Worker's email handler.
//
// A refund or cancel request from a sender Cloudflare authenticated (DMARC pass on the From domain) is handled at
// once: every live subscription cancelled, the newest payment refunded in full (src/refunds.ts), and a reply in the
// same thread within seconds. Aiden gets a summary he can answer the buyer from (Reply-To is the buyer).
// Everything else (other questions, spoofable senders, Stripe errors, old payments) is forwarded to Aiden as is,
// and a refund request among them gets a short "a person will finish this" reply.
//
// Loops: no reply to automatic mail, mailing lists or ourselves, at most REPLIES_PER_DAY replies to one sender, and
// a later message that changes nothing (a "thanks" in the thread) is forwarded without a reply.
import PostalMime from 'postal-mime'
import type { Env } from './app'
import { findByEmailHash } from './records'
import { refundAndCancel, stripeClient, type RefundOutcome } from './refunds'
import { hashEmail, normalizeEmail } from './token'

export const REPLIES_PER_DAY = 3
const REFUND_WORDS = /\b(refunds?|refunded|refunding|money back|cancel|cancell?ed|cancell?ing|cancell?ation|unsubscribe|chargeback|stop (charging|billing)|charged (me )?(again|twice))\b/i

export interface SupportDeps {
  fetch: typeof fetch
  now(): number
}

/** The first Authentication-Results field, if Cloudflare wrote it, says DMARC passed for the From domain. */
export function senderVerified(headers: { key: string; value: string }[], fromAddress: string): boolean {
  const first = headers.find((h) => h.key.toLowerCase() === 'authentication-results')
  if (!first) return false
  const v = first.value.replace(/\s+/g, ' ').trim()
  const authserv = v.split(';')[0].trim().split(' ')[0].toLowerCase()
  if (authserv !== 'mx.cloudflare.net') return false
  const dmarc = /(?:^|;)\s*dmarc=(\w+)([^;]*)/i.exec(v)
  if (!dmarc || dmarc[1].toLowerCase() !== 'pass') return false
  const domain = fromAddress.split('@')[1]?.toLowerCase()
  const headerFrom = /header\.from=([^\s;]+)/i.exec(dmarc[2])?.[1]?.toLowerCase()
  return !headerFrom || headerFrom === domain
}

/** The buyer's own words: quoted lines and everything from "On … wrote:" down are dropped. */
export function ownWords(text: string): string {
  const out: string[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*>/.test(line)) continue
    if (/^\s*On .{0,200}wrote:\s*$/.test(line) || (/^\s*On /.test(line) && /wrote:\s*$/.test(lines[i + 1] ?? ''))) break
    if (/^-{2,}\s*(Original|Forwarded) Message/i.test(line) || /^_{8,}$/.test(line.trim())) break
    out.push(line)
  }
  return out.join('\n').slice(0, 5000)
}

export function asksForRefund(subject: string, body: string): boolean {
  return REFUND_WORDS.test(subject) || REFUND_WORDS.test(body)
}

function isAutomatic(headers: { key: string; value: string }[], from: string, ours: string): boolean {
  const get = (k: string) => headers.find((h) => h.key.toLowerCase() === k)?.value?.trim().toLowerCase()
  const auto = get('auto-submitted')
  if (auto && auto !== 'no') return true
  if (/^(bulk|list|junk)$/.test(get('precedence') ?? '')) return true
  if (get('list-id') || get('list-unsubscribe')) return true
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(from)) return true
  return from === ours.toLowerCase()
}

const money = (amount: number, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(amount / 100)
const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })

function greeting(name: string | undefined): string {
  const first = name?.trim().split(/\s+/)[0] ?? ''
  return /^[\p{L}][\p{L}'-]{0,30}$/u.test(first) ? `Hi ${first},` : 'Hi,'
}

const CLOSE = ['', 'Is there anything else we can help with? Just reply to this email.', '', 'Reel Studio Support']
const PERSON = 'Thanks for your message. We got your refund request, and a person will finish it within one business day and email you back.'

/** What we tell the buyer, and the one line Aiden's summary leads with. `reply: null` = no reply. */
export function compose(outcome: RefundOutcome | { kind: 'unverified' }, address: string, name: string | undefined): { reply: string | null; summary: string; needsPerson: boolean } {
  const hi = greeting(name)
  const person = (summary: string) => ({ reply: [hi, '', PERSON, '', 'Reel Studio Support'].join('\n'), summary, needsPerson: true })
  if (outcome.kind === 'unverified') return person('Sender not verified (no DMARC pass), nothing done. Check it is really them, then refund in Stripe.')
  if (outcome.kind === 'error') return person(`Stripe failed (${outcome.step}). Nothing or only part was done: check Stripe.`)
  if (outcome.kind === 'none')
    return {
      reply: [hi, '', `We couldn't find a Reel Studio purchase under ${address}. If you paid with a different email address, send your request to this address from that one, and it will go through within a minute. If you can't, reply with the address you paid with and a person will sort it out within one business day.`, ...CLOSE].join('\n'),
      summary: `No purchase found for ${address}. If they reply with another address, find it in Stripe.`,
      needsPerson: true
    }
  const sub = outcome.cancelled.length ? ' and cancelled your Reel Studio subscription, so you won’t be charged again' : ''
  const subLine = outcome.cancelled.length ? `Cancelled ${outcome.cancelled.length} subscription(s).` : 'No live subscription.'
  const r = outcome.refund
  if (r.status === 'refunded')
    return {
      reply: [hi, '', `Done. We've refunded your ${money(r.amount, r.currency)} payment from ${day(r.paidAt)} in full${sub}. The refund goes back to your original payment method and usually shows up within 5 to 10 business days. The Reel Studio version you have installed keeps working.`, ...CLOSE].join('\n'),
      summary: `Refunded ${money(r.amount, r.currency)} (paid ${day(r.paidAt)}). ${subLine}`,
      needsPerson: false
    }
  if (r.status === 'already' && outcome.cancelled.length === 0)
    return { reply: null, summary: `Nothing to do: the newest payment (${money(r.amount, r.currency)}, ${day(r.paidAt)}) was already refunded and nothing is live. No reply sent.`, needsPerson: true }
  if (r.status === 'already')
    return {
      reply: [hi, '', `Done. We've cancelled your Reel Studio subscription, so you won't be charged again. Your last payment (${money(r.amount, r.currency)} from ${day(r.paidAt)}) was already refunded.`, ...CLOSE].join('\n'),
      summary: `${subLine} Newest payment already refunded.`,
      needsPerson: false
    }
  if (r.status === 'no payment')
    return {
      reply: [hi, '', `Done. We've cancelled your Reel Studio subscription, so you won't be charged. There was no payment to refund.`, ...CLOSE].join('\n'),
      summary: `${subLine} No payment to refund.`,
      needsPerson: false
    }
  const why = r.status === 'disputed' ? 'the newest payment is disputed' : `the newest payment (${money(r.amount, r.currency)}, ${day(r.paidAt)}) is older than the automatic window`
  return {
    reply: [hi, '', `We've cancelled your Reel Studio subscription${outcome.cancelled.length ? '' : ' (nothing was still active)'}, so you won't be charged again. A person will look at the refund within one business day and email you back.`, '', 'Reel Studio Support'].join('\n'),
    summary: `${subLine} Not refunded automatically: ${why}. Decide in Stripe.`,
    needsPerson: true
  }
}

async function repliesLeft(env: Env, key: string, nowMs: number): Promise<boolean> {
  const k = `sup:replies:${Math.floor(nowMs / 86_400_000)}:${key}`
  const n = Number((await env.PURCHASES.get(k, 'text')) ?? '0')
  if (n >= REPLIES_PER_DAY) return false
  await env.PURCHASES.put(k, String(n + 1), { expirationTtl: 2 * 86400 })
  return true
}

export async function handleSupportEmail(message: ForwardableEmailMessage, env: Env, deps: SupportDeps): Promise<void> {
  const forwardTo = env.SUPPORT_FORWARD_TO
  const raw = await new Response(message.raw).arrayBuffer()
  const forwardRaw = async () => {
    if (forwardTo) await message.forward(forwardTo)
  }
  let parsed: Awaited<ReturnType<typeof PostalMime.parse>>
  try {
    parsed = await PostalMime.parse(raw)
  } catch {
    return forwardRaw()
  }
  const address = normalizeEmail(parsed.from?.address)
  const subject = parsed.subject ?? ''
  const body = ownWords(parsed.text ?? (parsed.html ?? '').replace(/<[^>]+>/g, ' '))
  const headers = parsed.headers ?? []
  if (!address || isAutomatic(headers, address, env.FROM_EMAIL) || !asksForRefund(subject, body)) return forwardRaw()

  const nowMs = deps.now()
  const key = env.STRIPE_REFUND_KEY
  const secret = env.TOKEN_SECRET
  let outcome: RefundOutcome | { kind: 'unverified' }
  if (!senderVerified(headers, address)) outcome = { kind: 'unverified' }
  else if (!key || !secret) outcome = { kind: 'error', step: 'STRIPE_REFUND_KEY or TOKEN_SECRET not set' }
  else {
    const rec = await findByEmailHash(env.PURCHASES, await hashEmail(secret, address))
    outcome = await refundAndCancel(stripeClient(deps.fetch, key), { email: address, customers: rec?.customer ? [rec.customer] : [], paymentIntents: rec?.paymentIntent ? [rec.paymentIntent] : [] }, nowMs)
  }
  const said = compose(outcome, address, parsed.from?.name)
  console.log(`[support] refund request: ${outcome.kind}${outcome.kind === 'done' ? ` ${outcome.refund.status}, ${outcome.cancelled.length} cancelled` : ''}`)

  let replied = 'no reply'
  if (said.reply && (await repliesLeft(env, secret ? await hashEmail(secret, address) : address, nowMs))) {
    const reply = { from: { email: env.FROM_EMAIL, name: env.FROM_NAME + ' Support' }, subject: /^re:/i.test(subject) ? subject : `Re: ${subject || 'Your refund'}`, text: said.reply }
    try {
      await message.reply(reply)
      replied = 'replied'
    } catch {
      try {
        if (env.EMAIL) {
          await env.EMAIL.send({ ...reply, to: address, replyTo: env.FROM_EMAIL })
          replied = 'replied (new thread)'
        }
      } catch (e) {
        replied = `reply failed: ${String((e as { code?: string })?.code ?? e).slice(0, 80)}`
      }
    }
  }

  if (!forwardTo) return
  const tag = outcome.kind === 'done' && outcome.refund.status === 'refunded' ? `Refunded ${money(outcome.refund.amount, outcome.refund.currency)}` : said.needsPerson ? 'Needs you' : 'Handled'
  const summary = [
    said.summary,
    `Reply to the buyer: ${replied}.`,
    '',
    said.reply ? `What they were told:\n\n${said.reply}` : '',
    '',
    `---------- Their message (from ${address}) ----------`,
    `Subject: ${subject}`,
    '',
    (parsed.text ?? '').slice(0, 20_000)
  ].join('\n')
  try {
    if (!env.EMAIL) throw new Error('no EMAIL binding')
    await env.EMAIL.send({ to: forwardTo, from: { email: env.FROM_EMAIL, name: 'Reel Studio refund bot' }, replyTo: address, subject: `[${tag}] ${subject || '(no subject)'}`, text: summary })
  } catch {
    await forwardRaw()
  }
}
