// One task, however its number is written: with Backlog's zero_padded_ids, TASK-003 and TASK-3 are the same. Ids are compared by
// keyOf, and what is printed or recorded is the id as the project's own task file has it (storedIdOf). No dependencies.
const fs = require('fs');
const path = require('path');
const { taskIdOfFile } = require('./task-bases');

const ID = /^TASK-(\d+(?:\.\d+)*)$/i;
// 'task-003.01' → 'TASK-3.1'; anything that is no task id → ''.
const keyOf = (ref) => {
  const found = ID.exec(String(ref ?? '').trim());
  return found ? `TASK-${found[1].split('.').map(Number).join('.')}` : '';
};
const sameTask = (a, b) => Boolean(keyOf(a)) && keyOf(a) === keyOf(b);

// The id as the task's file spells it (a task that was put away too); with no file, as given.
const storedIdOf = (backlogDir, ref) => {
  const given = String(ref ?? '').trim().toUpperCase();
  for (const folder of ['tasks', 'completed', path.join('archive', 'tasks')]) {
    let names = [];
    try { names = fs.readdirSync(path.join(backlogDir, folder)); } catch { continue; }
    const found = names.map(taskIdOfFile).find((id) => sameTask(id, given));
    if (found) return found;
  }
  return given;
};

module.exports = { keyOf, sameTask, storedIdOf };
