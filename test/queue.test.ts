import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EMPTY, onRefusal, plan, type QueueFact, type QueueState, type Receiver, step } from '../queue.ts'

const fold = (facts: QueueFact[]): QueueState => facts.reduce(step, EMPTY)

const msg = (id: string, to: string) => ({ id, from: 'sender', to, text: `<tower-message from="VERA-08">\n${id}\n</tower-message>` })

const codex = (id: string, status: string, live = true): Receiver => ({ id, callsign: id.toUpperCase(), status, live })

test('a message waits in the queue until it is delivered or dropped', () => {
  const state = fold([
    [1, 'q', msg('m1', 'a')],
    [2, 'q', msg('m2', 'a')],
    [3, 'q', msg('m3', 'b')],
    [4, 'd', { id: 'm1' }],
    [5, 'x', { id: 'm3', why: 'gone' }],
  ])
  assert.deepEqual(
    state.pending.map((m) => [m.id, m.at]),
    [['m2', 2]],
  )
})

test('each receiver at its prompt takes its oldest message, one at a time', () => {
  const state = fold([
    [1, 'q', msg('m1', 'a')],
    [2, 'q', msg('m2', 'a')],
    [3, 'q', msg('m3', 'b')],
  ])
  const { deliver, drop } = plan(state, [codex('a', 'idle'), codex('b', 'done')])
  assert.deepEqual(
    deliver.map((m) => m.id),
    ['m1', 'm3'],
  )
  assert.deepEqual(drop, [])
  assert.equal('at' in deliver[0], false)
})

test('a receiver working, asking or already being typed to keeps its messages for later', () => {
  const state = fold([
    [1, 'q', msg('m1', 'a')],
    [2, 'q', msg('m2', 'b')],
    [3, 'q', msg('m3', 'c')],
  ])
  const { deliver, drop } = plan(state, [codex('a', 'working'), codex('b', 'needs_input'), codex('c', 'idle')], new Set(['c']))
  assert.deepEqual(deliver, [])
  assert.deepEqual(drop, [])
})

test('a message to a worker no longer running, or gone from the board, is dropped', () => {
  const state = fold([
    [1, 'q', msg('m1', 'a')],
    [2, 'q', msg('m2', 'gone')],
  ])
  const { deliver, drop } = plan(state, [codex('a', 'exited', false)])
  assert.deepEqual(deliver, [])
  assert.deepEqual(drop, [
    { id: 'm1', why: 'A is no longer running' },
    { id: 'm2', why: 'gone is no longer running' },
  ])
})

test('a refusal is retried while the worker is busy, never typed twice once it moved', () => {
  assert.equal(onRefusal('not_at_prompt'), 'retry')
  assert.equal(onRefusal('composer_holds'), 'retry')
  assert.equal(onRefusal('unavailable'), 'retry')
  assert.equal(onRefusal('moved'), 'typed')
  assert.equal(onRefusal('not_found'), 'drop')
})
