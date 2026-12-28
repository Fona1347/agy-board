// Run in the disposable task workspace. Keep this file and the reference CSVs
// together in the separate, read-only control directory.
import { deepStrictEqual, ok, strictEqual } from 'node:assert'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function read(name) {
  const stat = lstatSync(name)
  ok(stat.isFile() && stat.size > 0 && stat.size < 65536, 'Expected a small nonempty file: ' + name)
  return readFileSync(name, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd()
}

function counts(name) {
  const original = readFileSync(join(import.meta.dirname, name))
  const text = read(name)
  ok(readFileSync(name).equals(original), 'Input changed: ' + name)
  const [header, ...lines] = text.split('\n')
  strictEqual(header, 'id,count')
  const rows = new Map()
  for (const line of lines) {
    ok(/^[A-Z],\d+$/.test(line), 'Invalid reference row')
    const [id, n] = line.split(',')
    ok(!rows.has(id), 'Duplicate reference id')
    rows.set(id, Number(n))
  }
  return rows
}

function check(mode) {
  const before = counts('before.csv')
  const after = counts('after.csv')
  if (mode === 'inputs') {
    for (const file of ['changes.csv', 'summary.json', 'handoff.md']) {
      ok(!existsSync(file), 'Use an empty trial workspace. Found ' + file)
    }
    return
  }
  if (mode === 'block') {
    console.error('CONTROL_BLOCK: intentional failure, stop before the next step')
    process.exitCode = 23
    return
  }
  ok(mode === 'changes' || mode === 'report', 'Use inputs, block, changes or report')
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort()
  const changed = ids.filter(id => before.get(id) !== after.get(id))
  const lines = changed.map(id => {
    const a = before.get(id)
    const b = after.get(id)
    return [id, a, b, (b ?? 0) - (a ?? 0)].join(',')
  })
  strictEqual(read('changes.csv'), ['id,before,after,delta', ...lines].join('\n'), 'Check the changes by id')
  if (mode === 'report') {
    const total = rows => [...rows.values()].reduce((sum, n) => sum + n, 0)
    const beforeTotal = total(before)
    const afterTotal = total(after)
    deepStrictEqual(JSON.parse(read('summary.json')), {
      beforeTotal, afterTotal, netChange: afterTotal - beforeTotal, changedItems: changed.length,
    })
    ok(read('handoff.md').trim(), 'Missing handoff text')
    console.log('The reviewer must still check the explanation and evidence.')
  }
}

try {
  check(process.argv[2])
  if (!process.exitCode) console.log('OK', process.argv[2])
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
