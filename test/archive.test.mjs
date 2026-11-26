import assert from 'node:assert/strict'
import { test } from 'node:test'
import Hyperdrive from 'hyperdrive'
import { mkdir, readFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openFolder, archivePull, loadReceived, saveReceived } from '../lib.mjs'
import { tmpStore, tmpFolder, tmpDir, listFiles } from './helpers.mjs'

async function phoneDrive (files) {
  const { store } = await tmpStore()
  const drive = new Hyperdrive(store)
  await drive.ready()
  for (const [k, v] of Object.entries(files)) await drive.put('/' + k, Buffer.from(v))
  return drive
}

async function setup (files) {
  const drive = await phoneDrive(files)
  const { dir } = await tmpFolder()
  return { drive, dir, folder: openFolder(dir, { atomic: true }), received: new Set() }
}

test('archive pulls new files and records them', async () => {
  const { drive, dir, folder, received } = await setup({ 'a.jpg': 'aaa', 'b.jpg': 'bbb' })
  const r = await archivePull({ drive, folder, received })
  assert.deepEqual(await listFiles(dir), ['a.jpg', 'b.jpg'])
  assert.deepEqual([...received].sort(), ['/a.jpg', '/b.jpg'])
  assert.deepEqual(r.added.sort(), ['/a.jpg', '/b.jpg'])
  assert.deepEqual(r.skipped, [])
  assert.equal(r.version, drive.version)
})

test('archive never deletes', async () => {
  const { drive, dir, folder, received } = await setup({ 'a.jpg': 'aaa', 'b.jpg': 'bbb' })
  await archivePull({ drive, folder, received })
  await drive.del('/a.jpg')
  const r = await archivePull({ drive, folder, received })
  assert.deepEqual(await listFiles(dir), ['a.jpg', 'b.jpg'])
  assert.deepEqual(r.added, [])
})

test('a moved page is not fetched again', async () => {
  const { drive, dir, folder, received } = await setup({ 'a.jpg': 'aaa', 'b.jpg': 'bbb' })
  await archivePull({ drive, folder, received })
  await mkdir(join(dir, 'x'))
  await rename(join(dir, 'a.jpg'), join(dir, 'x/renamed.jpg'))
  await drive.put('/c.jpg', Buffer.from('ccc'))
  await archivePull({ drive, folder, received })
  assert.deepEqual(await listFiles(dir), ['b.jpg', 'c.jpg', 'x/renamed.jpg'])
})

test('a changed page is skipped, local copy kept', async () => {
  const { drive, dir, folder, received } = await setup({ 'a.jpg': 'original' })
  await archivePull({ drive, folder, received })
  await drive.put('/a.jpg', Buffer.from('a rescanned, longer page'))
  const r = await archivePull({ drive, folder, received })
  assert.equal(await readFile(join(dir, 'a.jpg'), 'utf8'), 'original')
  assert.ok(r.skipped.includes('/a.jpg'))
  assert.deepEqual(r.added, [])
})

test('an unchanged received page is not reported as skipped', async () => {
  const { drive, folder, received } = await setup({ 'a.jpg': 'original' })
  await archivePull({ drive, folder, received })
  const r = await archivePull({ drive, folder, received })
  assert.deepEqual(r.skipped, [])
})

test('a local file that was never received is skipped and not overwritten', async () => {
  const { drive, dir, folder, received } = await setup({ 'a.jpg': 'from phone', 'b.jpg': 'bbb' })
  const { dir: other } = await tmpFolder({ 'a.jpg': 'mine' })
  await mkdir(dirname(join(dir, 'a.jpg')), { recursive: true })
  await rename(join(other, 'a.jpg'), join(dir, 'a.jpg'))
  const r = await archivePull({ drive, folder, received })
  assert.equal(await readFile(join(dir, 'a.jpg'), 'utf8'), 'mine')
  assert.deepEqual(r.skipped, ['/a.jpg'])
  assert.deepEqual(r.added, ['/b.jpg'])
  assert.deepEqual([...received].sort(), ['/a.jpg', '/b.jpg'])
})

test('received survives a restart', async () => {
  const dir = await tmpDir()
  await saveReceived(dir, 'aa', new Set(['/a.jpg', '/b.jpg']))
  assert.deepEqual([...await loadReceived(dir, 'aa')].sort(), ['/a.jpg', '/b.jpg'])
  assert.equal((await loadReceived(dir, 'bb')).size, 0)
  assert.equal((await loadReceived(await tmpDir(), 'aa')).size, 0)
})

test('a pre-existing local file is kept, marked received, and not fetched after a move', async () => {
  const { drive, dir, folder, received } = await setup({ 'a.jpg': 'from phone' })
  const { dir: other } = await tmpFolder({ 'a.jpg': 'mine' })
  await rename(join(other, 'a.jpg'), join(dir, 'a.jpg'))
  const first = await archivePull({ drive, folder, received })
  assert.deepEqual(first.skipped, ['/a.jpg'])
  assert.ok(received.has('/a.jpg'))
  assert.equal(await readFile(join(dir, 'a.jpg'), 'utf8'), 'mine')
  await mkdir(join(dir, 'x'))
  await rename(join(dir, 'a.jpg'), join(dir, 'x/a.jpg'))
  const second = await archivePull({ drive, folder, received })
  assert.deepEqual(await listFiles(dir), ['x/a.jpg'])
  assert.deepEqual(second.added, [])
})
