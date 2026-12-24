// Unique ids for items, charges and people — and repair of ids that were saved
// by older versions of the app.

let counter = 0;

// Every call returns a new string. It carries a random part, so ids made in a
// later page load can never collide with ids that were saved earlier.
export function makeId() {
  counter += 1;
  return 'id' + Date.now().toString(36) + '-' + counter.toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * repairIds(state, newId = makeId) — a saved bill whose items, charges and people all
 * have unique ids, and whose references follow the repairs. Returns a new object
 * with repaired lists (the input is not changed).
 * Fixes: missing ids, ids that repeat inside a list, an id shared between two lists,
 * item.assignees pointing at a duplicate or unknown person, and fixed / paid entries
 * keyed by a duplicate or unknown person id. Anything that is not a plain object is dropped.
 */
export function repairIds(state, newId = makeId) {
  if (!isPlainObject(state)) return state;
  state = { ...state };
  const taken = new Set();
  // first id seen for each original id — a later duplicate is re-pointed to it
  const firstPersonId = new Map();

  const fixList = (list, isPeople) => {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const entry of list) {
      if (!isPlainObject(entry)) continue;
      const old = typeof entry.id === 'string' && entry.id !== '' ? entry.id : null;
      let id = old;
      if (id == null || taken.has(id)) id = newId();
      taken.add(id);
      entry.id = id;
      if (isPeople && old != null && !firstPersonId.has(old)) firstPersonId.set(old, id);
      out.push(entry);
    }
    return out;
  };

  state.people = fixList(state.people, true);
  state.items = fixList(state.items, false);
  state.extras = fixList(state.extras, false);

  const personIds = new Set(state.people.map(p => p.id));
  const fixPersonId = (id) => (personIds.has(id) ? id : firstPersonId.get(id));

  for (const it of state.items) {
    if (!Array.isArray(it.assignees)) continue;
    const fixed = [];
    for (const a of it.assignees) {
      const id = fixPersonId(a);
      if (id != null && !fixed.includes(id)) fixed.push(id);
    }
    it.assignees = fixed;
  }
  for (const key of ['fixed', 'paid']) {
    const src = state[key];
    const out = {};
    if (isPlainObject(src)) {
      for (const k of Object.keys(src)) {
        const id = fixPersonId(k);
        if (id == null) continue;
        if (!(id in out) || out[id] === '' || out[id] == null) out[id] = src[k];
      }
    }
    state[key] = out;
  }
  return state;
}
