import { afterAll, beforeAll, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { AgentTask, TaskFeedback } from '../shared/types'
import { Client, startServer, type Server } from './harness'
import { until } from './support/until'

let server: Server
let owner: Client
let canvasId: string
let socket: WebSocket
const messages: { type: string; task?: AgentTask; feedback?: TaskFeedback }[] = []

beforeAll(async () => {
  server = await startServer({ RESIDENT_TASK_LIMIT: '10' })
  owner = await new Client(server).signUp('durability@orbit.test', 'Owner')
  canvasId = (await (await owner.post('/api/canvases', { name: 'Board' })).json()).id
  socket = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: owner.header() } })
  socket.on('open', () =>
    socket.send(JSON.stringify({ type: 'join', canvasId, clientId: 'board', name: 'Owner', kind: 'user' })),
  )
  socket.on('message', (data) => messages.push(JSON.parse(String(data))))
  await until(() => messages.some((m) => m.type === 'init'))
}, 60_000)

afterAll(async () => {
  socket?.close()
  await server?.stop()
})

async function refused(table: 'tasks' | 'feedback', send: () => Promise<Response>) {
  await server.sql(`alter table ${table} add constraint refuse_write check (false) not valid`)
  try {
    const response = await send()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: "Couldn't save that change. Try again.", code: 'not_saved' })
  } finally {
    await server.sql(`alter table ${table} drop constraint refuse_write`)
  }
}

it('keeps refused submissions out of the board and refunds them, including when a request id is reused', async () => {
  const post = () => owner.post(`/api/canvases/${canvasId}/cards`, { title: 'One card', requestId: 'same-send' })
  const used = async () => (await (await owner.get('/api/agent-allowance')).json()).used
  await refused('tasks', post)
  expect(await used()).toBe(0)
  expect(await server.sql(`select id from tasks where canvas_id='${canvasId}'`)).toEqual([])
  const card = await (await post()).json()
  expect(card.submission).toBe('queue')
  expect(await server.sql(`select id from tasks where canvas_id='${canvasId}'`)).toEqual([{ id: card.id }])
  const reply = () => owner.post(`/api/tasks/${card.id}/feedback`, { text: 'More blue' })
  await refused('feedback', reply)
  expect(await used()).toBe(1)
  expect(await server.sql(`select id from feedback where canvas_id='${canvasId}'`)).toEqual([])
  const item = await (await reply()).json()
  expect(await server.sql(`select id from feedback where canvas_id='${canvasId}'`)).toEqual([{ id: item.id }])
  await refused('tasks', () => owner.post(`/api/canvases/${canvasId}/cards/${card.id}/done`))
  expect(await server.sql(`select ended_at from tasks where id='${card.id}'`)).toEqual([{ ended_at: null }])
  // A later successful stop is a barrier on this socket. It also checks that the
  // rejected completion didn't leave the card closed in the live log.
  const stopped = await (await owner.post(`/api/canvases/${canvasId}/cards/${card.id}/stop`)).json()
  expect(stopped.failedAt).toBeDefined()
  await until(() => messages.some((m) => m.task?.failedAt))
  expect(messages.filter((m) => m.type === 'task').map((m) => m.task)).toEqual([
    expect.objectContaining({ id: card.id }),
    expect.objectContaining({ id: card.id, failedAt: stopped.failedAt }),
  ])
  expect(messages.filter((m) => m.type === 'feedback').map((m) => m.feedback?.id)).toEqual([item.id])
  expect(await used()).toBe(2)
})
