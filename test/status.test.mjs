import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, stat, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createStatus, createPublishStatus } from '../lib.mjs'
import { tmpDir } from './helpers.mjs'

const read = async (file) => JSON.parse(await readFile(file, 'utf8'))

test('start writes syncing true and stop writes false', async () => {
  const file = join(await tmpDir(), 'state/status.json')
  const status = createStatus(file)
  await status.start()
  assert.equal((await read(file)).syncing, true)
  await status.stop()
  assert.equal((await read(file)).syncing, false)
})

test('progress rewrites the file only after the throttle', async () => {
  const file = join(await tmpDir(), 'status.json')
  let t = 1_000_000
  const status = createStatus(file, { throttleMs: 30000, now: () => t })
  await status.start()
  const first = (await read(file)).at
  t += 10_000
  await status.progress()
  assert.equal((await read(file)).at, first)
  t += 21_000
  await status.progress()
  const later = await read(file)
  assert.equal(later.syncing, true)
  assert.notEqual(later.at, first)
})

test('a null status file writes nothing', async () => {
  const dir = await tmpDir()
  const status = createStatus(null)
  await status.start()
  await status.progress()
  await status.stop()
  assert.deepEqual(await readdir(dir), [])
})

test('publish status reports connection changes', async () => {
  const file = join(await tmpDir(), 'status.json')
  const status = createPublishStatus(file)
  try {
    await status.connected(1)
    const on = await read(file)
    assert.equal(on.role, 'publish')
    assert.equal(on.connected, true)
    await status.connected(0)
    assert.equal((await read(file)).connected, false)
  } finally {
    status.close()
  }
})

test('an upload sets uploading and lastUpload, quiet clears uploading', async () => {
  const file = join(await tmpDir(), 'status.json')
  let t = 1_000_000
  const status = createPublishStatus(file, { now: () => t, quietMs: 5000 })
  try {
    await status.uploaded()
    const up = await read(file)
    assert.equal(up.uploading, true)
    assert.equal(up.lastUpload, new Date(t).toISOString())
    t += 6000
    await status.tick()
    const quiet = await read(file)
    assert.equal(quiet.uploading, false)
    assert.equal(quiet.lastUpload, up.lastUpload)
  } finally {
    status.close()
  }
})

test('heartbeat rewrites at', async () => {
  const file = join(await tmpDir(), 'status.json')
  let t = 1_000_000
  const status = createPublishStatus(file, { now: () => t, heartbeatMs: 60000 })
  try {
    await status.connected(0)
    const first = await read(file)
    assert.equal(first.lastUpload, null)
    t += 61_000
    await status.tick()
    assert.notEqual((await read(file)).at, first.at)
  } finally {
    status.close()
  }
})

test('a null publish status file writes nothing', async () => {
  const dir = await tmpDir()
  const status = createPublishStatus(null)
  await status.connected(1)
  await status.uploaded()
  status.close()
  assert.deepEqual(await readdir(dir), [])
})

test('a burst of uploads is written once per second', async () => {
  const file = join(await tmpDir(), 'status.json')
  let t = 1_000_000
  const status = createPublishStatus(file, { now: () => t })
  try {
    await status.uploaded()
    const first = await read(file)
    for (let i = 0; i < 50; i++) {
      t += 10
      await status.uploaded()
    }
    const burst = await read(file)
    assert.equal(burst.at, first.at)
    assert.equal(burst.lastUpload, first.lastUpload)
    t += 600
    await status.uploaded()
    const later = await read(file)
    assert.notEqual(later.at, first.at)
    assert.equal(later.lastUpload, new Date(t).toISOString())
  } finally {
    status.close()
  }
})

test('a restarted publisher keeps the last upload time but is not uploading', async () => {
  const file = join(await tmpDir(), 'status.json')
  let t = 1_000_000
  const before = createPublishStatus(file, { now: () => t })
  await before.uploaded()
  const lastUpload = (await read(file)).lastUpload
  before.close()
  t += 1000
  const after = createPublishStatus(file, { now: () => t })
  try {
    await after.tick()
    const s = await read(file)
    assert.equal(s.lastUpload, lastUpload)
    assert.equal(s.uploading, false)
  } finally {
    after.close()
  }
})

test('a corrupt status file starts with no last upload', async () => {
  const dir = await tmpDir()
  const file = join(dir, 'status.json')
  await writeFile(file, 'not json')
  const status = createPublishStatus(file)
  try {
    await status.tick()
    await status.connected(0)
    assert.equal((await read(file)).lastUpload, null)
  } finally {
    status.close()
  }
})
