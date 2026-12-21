import { workerData } from 'node:worker_threads'
import { BoardDatabase } from '../src/host/db.ts'

// Start both independent SQLite connections together, after both modules have loaded.
const barrier = new Int32Array(workerData.barrier)
for (const [i, file] of workerData.files.entries()) {
  if (Atomics.add(barrier, i, 1) === 0) {
    if (Atomics.wait(barrier, i, 1, 5_000) === 'timed-out') throw new Error('Other board entry did not start.')
  } else Atomics.notify(barrier, i)
  const board = new BoardDatabase(file, { recoverOrphans: false })
  try {
    board.db.prepare('SELECT execution_id, conversation_id FROM task_withdrawn_turns LIMIT 1').get()
    board.db.prepare('SELECT review_json FROM task_conversations LIMIT 1').get()
    board.db.prepare('SELECT isolation_json, run_scope, pending_questions_json FROM task_executions LIMIT 1').get()
  } finally { board.close() }
}
