/**
 * The queue of messages to workers on Codex. Codex loads no plugin the tower names (a Codex plugin loads only once
 * installed into the user's own `CODEX_HOME`), so a Codex worker has no inbox to listen on: the server keeps its
 * messages in the system stream `queue` and types each into its composer with the core's `tower/submit/at-prompt`
 * once it sits at its prompt with nothing typed there. The stream keeps the queue across a restart of the extension.
 *
 * Plain functions over the stream's facts and the board's cards, so the tests run them without a tower.
 */

/** The stream the queue is kept in. */
export const QUEUE = 'queue'

/**
 * A message queued for a worker on Codex: `id` its own, `from` and `to` the sessions of the sender and the receiver,
 * `text` the whole prompt (`towerMessage`), as the receiver's model reads it.
 */
export type Queued = { id: string; from: string; to: string; text: string }

/** Why a queued message left the queue undelivered, in words for the tower's log. */
export type Dropped = { id: string; why: string }

/** The queue's facts by code: `q` queued, `d` delivered (submitted into the receiver's composer), `x` dropped. */
export type QueueFact = [at: number, code: 'q', fact: Queued] | [at: number, code: 'd', fact: { id: string }] | [at: number, code: 'x', fact: Dropped]

/** The messages still waiting, oldest first, each with when it was queued. */
export type QueueState = { pending: (Queued & { at: number })[] }

export const EMPTY: QueueState = { pending: [] }

export const step = (state: QueueState, [at, code, fact]: QueueFact): QueueState => {
  if (code === 'q') return { pending: [...state.pending, { ...fact, at }] }
  return { pending: state.pending.filter((m) => m.id !== fact.id) }
}

/** What the queue reads of a card: the board's `Card` holds more. */
export type Receiver = { id: string; callsign: string; status: string; live: boolean }

/** A Codex worker takes a prompt typed into its composer only here: Codex has no `watching`. */
const AT_PROMPT: ReadonlySet<string> = new Set(['idle', 'done', 'failed'])

/** What to do with the queue now: the next message of each receiver at its prompt, and those whose receiver is gone. */
export type Plan = { deliver: Queued[]; drop: Dropped[] }

/**
 * One message per receiver at a time, its oldest, since the first starts a turn: the next waits for that turn's end.
 * A receiver no card holds any more, or one no longer running, takes none: its messages are dropped, since a resumed
 * worker runs as a new session, and the sender is told nothing it didn't already read when it sent.
 */
export const plan = (state: QueueState, receivers: Receiver[], busy: ReadonlySet<string> = new Set()): Plan => {
  const byId = new Map(receivers.map((r) => [r.id, r]))
  const deliver: Queued[] = []
  const drop: Dropped[] = []
  const taken = new Set<string>()
  for (const { at: _, ...m } of state.pending) {
    const to = byId.get(m.to)
    if (!to || !to.live) {
      drop.push({ id: m.id, why: `${to?.callsign ?? m.to} is no longer running` })
      continue
    }
    if (taken.has(m.to) || busy.has(m.to) || !AT_PROMPT.has(to.status)) {
      taken.add(m.to)
      continue
    }
    taken.add(m.to)
    deliver.push(m)
  }
  return { deliver, drop }
}

/**
 * What `tower/submit/at-prompt`'s refusal means for a queued message: `retry` while the worker is busy or text sits
 * in its composer; `typed` when the worker moved as it was typed, which leaves the text unsent in its composer for the
 * worker or the user to send (typing it again would double it); `drop` for anything else.
 */
export const onRefusal = (code: string): 'retry' | 'typed' | 'drop' =>
  code === 'not_at_prompt' || code === 'composer_holds' || code === 'unavailable' ? 'retry' : code === 'moved' ? 'typed' : 'drop'
