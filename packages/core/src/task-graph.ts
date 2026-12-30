import type { Task } from './contracts.ts'

export function activeTask(task: Task) {
  return task.work?.status === 'running' || task.work?.status === 'stopping'
}

// Only IDs are stored. Readiness is derived from the current workspace and is
// never a trigger to run a model. A missing or out-of-scope edge fails closed.
export function taskGraph(tasks: Task[], hidden?: ReadonlySet<string>) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const downstream = new Map<string, Task[]>()
  for (const task of tasks) {
    for (const id of task.dependsOn ?? []) {
      const links = downstream.get(id) ?? []
      links.push(task)
      downstream.set(id, links)
    }
  }

  function dependencies(task: Task) {
    const parents = (task.dependsOn ?? []).map((id) => {
      const parent = hidden?.has(id) ? undefined : byId.get(id)
      return parent?.project === task.project ? parent : undefined
    })
    for (let i = 0; i < (task.unavailableDependencyCount ?? 0); i++) parents.push(undefined)
    return parents
  }
  function dependents(task: Task) {
    return downstream.get(task.id) ?? []
  }
  function canReopen(task: Task) {
    return !dependents(task).some((child) => child.done || activeTask(child))
  }
  function blocked(task: Task) {
    return dependencies(task).some((dependency) => !dependency?.done)
  }
  function status(task: Task) {
    if (task.done) return 'done'
    if (activeTask(task)) return 'active'
    return blocked(task) ? 'blocked' : 'ready'
  }
  // Iterative for long chains. Traversing the inverse graph once also makes
  // the same check inexpensive for every option in the dependency picker.
  function excluded(task: Task) {
    const seen = new Set([task.id])
    for (const id of seen) {
      for (const child of downstream.get(id) ?? []) seen.add(child.id)
    }
    return seen
  }
  return { dependencies, dependents, canReopen, blocked, status, excluded }
}
export type TaskGraph = ReturnType<typeof taskGraph>
