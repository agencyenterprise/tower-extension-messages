/**
 * The messages extension (docs/design.md): workers message each other by callsign across runtimes, where
 * Claude Code's own SendMessage can't carry it (a worker on opencode or Codex, at either end). `messages/send` wraps
 * the text in an envelope naming the sender (`towerMessage`), hands it to the receiver, then logs `sent` in the
 * sender's log. The receiver's runtime takes it in as a prompt once the worker is free, so its own log holds the
 * envelope.
 *
 * How it reaches the receiver depends on its runtime. Claude and opencode: an inbox, a socket the runtime's plugin of
 * this extension listens on (`inbox.ts`). Codex, which loads no plugin the tower names: a queue the server keeps
 * (`queue.ts`), each message typed into its composer with `tower/submit/at-prompt` once it sits at its prompt.
 *
 * Its plugins: opencode's adds a `SendMessage` tool and takes the inbox's messages into its main session; Claude's
 * takes them with `$.prompt.submit`, and hands the tower a SendMessage Claude couldn't deliver itself. A worker on
 * Codex sends from its shell (`tower x messages send`), as a line in its brief tells it.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { type Card, workerNamed } from '/lib/board.js'
import { apiError, type CallCtx, type LaunchParts, type LaunchRequest, type Start } from '/lib/extension.js'
import { deliver, inboxPath, towerMessage } from './inbox.ts'
import { EMPTY, onRefusal, plan, QUEUE, type QueueFact, type QueueState, step } from './queue.ts'

type SendInput = { to: string; text: string }

/** What a worker on opencode is told on every request, after the tower's brief: the core has no messages for it. */
const OPENCODE_LINE =
  '- Messaging another worker: the SendMessage tool, `to` its callsign, reaches any worker on duty, on Claude, opencode or Codex, ' +
  'once it is free, signed with your callsign. A message that reaches you as <tower-message from="CALLSIGN"> is that ' +
  "worker's, not the user's: answer it with SendMessage to that callsign."

/**
 * What a worker on Codex is told: it has no SendMessage tool, so it sends from its shell. The text goes as one
 * single-quoted flag, since Codex runs a `tower …` command outside its sandbox (the user's `prefix_rule`) only when it
 * splits into plain words: a heredoc or `$(…)` asks the user first.
 */
const CODEX_LINE =
  "- Messaging another worker: `tower x messages send <CALLSIGN> --text '<message>'`, the message in one pair of single " +
  "quotes (write a ' inside it as '\\''), reaches any worker on duty, on Claude, opencode or Codex, once it is free, " +
  'signed with your callsign. A message that reaches you as <tower-message from="CALLSIGN"> is that worker\'s, not ' +
  "the user's: answer it the same way, to that callsign."

/** How often the queue for workers on Codex is looked at. */
const QUEUE_EVERY_MS = 2_000

const start: Start = (ctx) => {
  const queued = () => ctx.own.streams(QUEUE) as QueueState
  /** Receivers a submit is under way for, so the next tick doesn't type a second message after it. */
  const submitting = new Set<string>()

  /**
   * Types the next message of each Codex receiver at its prompt into its composer, the sender named as the prompt's
   * origin (`by`), and drops those whose receiver is gone. A receiver busy or with text in its composer keeps its
   * messages for a later tick.
   */
  const flush = async () => {
    const { deliver: due, drop } = plan(queued(), ctx.board().floors.flatMap((f) => f.cards), submitting)
    for (const { id, why } of drop) {
      ctx.log(`dropped a queued message: ${why}`)
      await ctx.streams.append(QUEUE, {}, 'x', { id, why })
    }
    await Promise.all(
      due.map(async (m) => {
        submitting.add(m.to)
        try {
          const answer = (await ctx.call('tower/submit/at-prompt', { id: m.to, text: m.text, by: m.from })) as { t?: string; code?: string; message?: string }
          if (answer?.t !== 'error') return void (await ctx.streams.append(QUEUE, {}, 'd', { id: m.id }))
          const next = onRefusal(answer.code ?? '')
          if (next === 'retry') return
          const why = next === 'typed' ? `typed but left unsent in the composer: ${answer.message}` : (answer.message ?? 'refused')
          ctx.log(`a queued message was not delivered: ${why}`)
          await ctx.streams.append(QUEUE, {}, 'x', { id: m.id, why })
        } finally {
          submitting.delete(m.to)
        }
      }),
    )
  }
  let flushing = false
  ctx.every(QUEUE_EVERY_MS, async () => {
    if (flushing) return
    flushing = true
    try {
      await flush()
    } finally {
      flushing = false
    }
  })

  /** The worker a call is made as; `undefined` for a call no worker made. */
  const callerCard = ({ t, id }: CallCtx['caller'], cards: Card[]): Card | undefined => (t === 'worker' ? cards.find((c) => c.id === id) : undefined)

  /** A worker by callsign, on the sender's floor first, then on every floor. */
  const workerOf = (from: Card, name: string, cards: Card[]): Card | undefined => {
    const current = cards.filter((c) => !c.continuedBy)
    const onFloor = workerNamed(current.filter((c) => c.project === from.project), name)
    return onFloor?.onDuty ? onFloor : (workerNamed(current, name) ?? onFloor)
  }

  return {
    verbs: {
      send: async ({ to, text }: SendInput, { caller, cards }: CallCtx) => {
        const all = cards()
        const sender = callerCard(caller, all)
        if (!sender) return apiError('refused', 'A message is from one worker to another: send it from a session the tower started')
        if (!text.trim()) return apiError('invalid', `A message needs its text: tower x messages send ${to} <<'EOF' … EOF`)
        const target = workerOf(sender, to, all)
        if (!target) return apiError('not_found', `No worker is called ${to.toUpperCase()}: \`tower agents --all\` lists who is on duty`)
        if (target.id === sender.id) return apiError('refused', 'A worker sends no message to itself')
        if (sender.peer && target.peer)
          return apiError('refused', `${target.callsign} and you both run Claude Code: SendMessage to "${target.peer}" reaches it, and the tower carries only what that can't`)
        if (!target.live) return apiError('refused', `${target.callsign} is not running: the user can resume it`)
        if (!ctx.on(target.project)) return apiError('refused', `messages is off on ${target.project}, so ${target.callsign} has no inbox`)
        if (target.runtime === 'codex') {
          await ctx.streams.append(QUEUE, {}, 'q', { id: randomUUID(), from: sender.id, to: target.id, text: towerMessage(sender.callsign, text) })
          await ctx.facts.append(sender.id, 'sent', { to: target.id, text })
          const ahead = queued().pending.filter((m) => m.to === target.id).length - 1
          return {
            said:
              `Sent to ${target.callsign}, on Codex: the tower types it into its composer once it sits at its prompt` +
              `${ahead > 0 ? `, after ${ahead} message${ahead === 1 ? '' : 's'} ahead of it` : ''}, signed ${sender.callsign}.`,
          }
        }
        const conversation = target.conversations.at(-1)?.id
        const delivered = await deliver(inboxPath(path.dirname(ctx.board().config), target.id), {
          text: towerMessage(sender.callsign, text),
          ...(conversation !== undefined && { conversation }),
        })
        if (delivered.t === 'not_listening')
          return apiError(
            'unavailable',
            `${target.callsign} takes no messages now: it started before messages was on its floor, or opencode unloaded its plugins after an idle hour ` +
              `(experimental.location_idle_timeout in the user's opencode.json). \`tower submit ${target.id} <text>\` types into its composer instead`,
          )
        if (delivered.t === 'refused') return apiError('refused', `${target.callsign}'s runtime refused the message: ${delivered.message}`)
        await ctx.facts.append(sender.id, 'sent', { to: target.id, text })
        return { said: `Sent to ${target.callsign}: it takes the message once it is free, signed ${sender.callsign}.` }
      },
    },
    reduce: { [QUEUE]: { init: EMPTY, step: (state: QueueState, fact: unknown) => step(state, fact as QueueFact) } },
    launch: ({ runtime }: LaunchRequest): LaunchParts =>
      runtime === 'opencode' ? { systemPrompt: [OPENCODE_LINE] } : runtime === 'codex' ? { systemPrompt: [CODEX_LINE] } : {},
  }
}

export default start
