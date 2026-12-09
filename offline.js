// =============================================================================
// Offline support for Lists, Trips, Ideas, Tic Tac, Drinks and Sticker.
//
// - Reads: every successful load is saved on the phone (IndexedDB). With no
//   connection, the last saved copy is shown instead.
// - Writes: changes go into an outbox that is kept on the phone and sent in
//   order as soon as there is a connection. They show on screen right away.
// - Rows made offline get a temporary negative id. When the server creates the
//   real row, later changes in the outbox (and the rows on screen) switch to
//   the real id.
// - Conflicts: the last change to reach the server wins. A change the server
//   refuses is dropped with a toast.
// =============================================================================

import { tr } from "./i18n.js";

// ---------- tiny IndexedDB key/value store ----------
let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("duo-offline", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
}
export async function kvGet(key) {
  try {
    const d = await db();
    return await new Promise((resolve, reject) => {
      const req = d.transaction("kv").objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch { return undefined; }
}
export async function kvSet(key, value) {
  try {
    const d = await db();
    await new Promise((resolve, reject) => {
      const tx = d.transaction("kv", "readwrite");
      tx.objectStore("kv").put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
}

/** True when an error means "couldn't reach the server" rather than "the server said no". */
export function isNetworkError(err) {
  if (!err) return false;
  if (!navigator.onLine) return true;
  return /failed to fetch|load failed|networkerror|network request failed|fetch failed|timed out|offline/i.test(err.message ?? String(err));
}

// Reads give up quickly (there's a saved copy); writes wait longer, since a write
// that times out but did reach the server would be sent twice.
const READ_TIMEOUT_MS = 8000, WRITE_TIMEOUT_MS = 30000;
const timeout = (ms) => new Promise((resolve) =>
  setTimeout(() => resolve({ data: null, error: new Error("Request timed out (offline?)") }), ms));

/**
 * Run a read, falling back to the copy saved under `key` when there's no connection.
 * Offline it doesn't even try: Supabase would first spend ~30 s retrying the login token.
 * Resolves to { data, error, cached }.
 */
export async function cachedQuery(key, run) {
  if (navigator.onLine) {
    const res = await Promise.race([run(), timeout(READ_TIMEOUT_MS)]);
    if (!res.error) {
      kvSet(key, res.data);
      return { data: res.data, error: null, cached: false };
    }
    if (!isNetworkError(res.error)) return { data: null, error: res.error, cached: false };
  }
  const data = await kvGet(key);
  if (data === undefined) return { data: null, error: new Error(tr("You're offline and nothing is saved on this phone yet.")), cached: true };
  return { data, error: null, cached: true };
}

// Columns that point at another row and may hold a temporary id
const REFS = ["id", "list_id", "trip_id"];
const isTemp = (v) => typeof v === "number" && v < 0;

/**
 * After an offline insert reached the server: in a Map of rows (id -> row), swap
 * the temporary id for the real one, on the row itself and wherever it's referenced.
 */
export function remapRows(map, temp, row) {
  if (map.has(temp)) {
    const local = map.get(temp);
    map.delete(temp);
    // keep local changes made since (they're still in the outbox)
    map.set(row.id, { ...row, ...local, id: row.id, created_at: row.created_at ?? local.created_at });
  }
  for (const r of map.values()) for (const k of REFS) if (r[k] === temp) r[k] = row.id;
}

export function createOffline({ sb, toast }) {
  let user = null;
  let ops = [];      // the outbox, oldest first: { kind, table, row?, local?, temp?, match?, patch? }
  let idMap = {};    // temp id -> real id (for edits made later from a stale screen)
  let sending = null; // the op being sent right now
  let flushing = null;
  let seq = 0;
  let retryTimer = 0;
  const listeners = { inserted: new Set(), synced: new Set(), status: new Set() };
  const emit = (name, ...args) => listeners[name].forEach((fn) => { try { fn(...args); } catch (e) { console.error(e); } });

  const outboxKey = () => `${user}:outbox`;
  const persist = () => (user ? kvSet(outboxKey(), { ops }) : Promise.resolve());
  const resolve = (v) => (isTemp(v) && idMap[v] != null ? idMap[v] : v);
  const resolveRefs = (obj) => {
    if (!obj) return obj;
    const out = { ...obj };
    for (const k of REFS) if (k in out) out[k] = resolve(out[k]);
    return out;
  };
  const refersTo = (op, temp) => [op.match, op.row, op.patch].some((o) => o && REFS.some((k) => o[k] === temp));
  const matches = (row, match) => Object.entries(match).every(([k, v]) => row[k] === v);

  async function start(userId) {
    user = userId;
    const saved = await kvGet(outboxKey());
    if (user !== userId) return;
    ops = saved?.ops ?? [];
    // queued changes are rewritten as inserts land, so the map is only for screens
    // still showing a temporary id: a fresh start doesn't need the old one
    idMap = {};
    emit("status");
    flush();
  }

  function stop() {
    user = null;
    ops = [];
    idMap = {};
    clearTimeout(retryTimer);
    emit("status");
  }

  /** Rows of `table` as the server last sent them, with the changes still in the outbox on top. */
  function overlay(table, rows) {
    let out = rows.map((r) => ({ ...r }));
    for (const op of ops) {
      if (op.table !== table) continue;
      if (op.kind === "insert") {
        if (!out.some((r) => r.id === op.temp)) out.push({ ...op.local });
      } else {
        const m = resolveRefs(op.match);
        if (op.kind === "update") out = out.map((r) => (matches(r, m) ? { ...r, ...op.patch } : r));
        else out = out.filter((r) => !matches(r, m));
      }
    }
    return out;
  }

  /** Load a whole table (works offline from the saved copy). */
  async function select(table) {
    const res = await cachedQuery(`${user}:t:${table}`, () => sb.from(table).select("*").order("created_at"));
    // offline with nothing saved yet: still show what was made offline
    if (res.error && isNetworkError(res.error)) return { data: overlay(table, []), error: null, cached: true };
    if (res.error) return res;
    return { ...res, data: overlay(table, res.data) };
  }

  function queue(op) {
    ops.push(op);
    persist();
    emit("status");
    flush();
  }

  /** Insert a row. Returns the row to show right away (with a temporary id). */
  function insert(table, row, extra = {}) {
    const temp = -(Date.now() * 100 + (seq++ % 100));
    row = resolveRefs(row);
    const local = { created_at: new Date().toISOString(), ...extra, ...row, id: temp };
    queue({ kind: "insert", table, row, local, temp });
    return local;
  }

  function update(table, match, patch) {
    queue({ kind: "update", table, match: resolveRefs(match), patch: resolveRefs(patch) });
  }

  function remove(table, match) {
    match = resolveRefs(match);
    // Deleting a row that never reached the server: just forget it and its changes
    const temp = match.id;
    const ins = isTemp(temp) && ops.find((o) => o.kind === "insert" && o.temp === temp);
    if (ins && ins !== sending) {
      ops = ops.filter((o) => o !== ins && !refersTo(o, temp));
      persist();
      emit("status");
      return;
    }
    queue({ kind: "delete", table, match });
  }

  function send(op) {
    const q = sb.from(op.table);
    if (op.kind === "insert") return q.insert(op.row).select().single();
    let f = op.kind === "update" ? q.update(op.patch) : q.delete();
    for (const [k, v] of Object.entries(op.match)) f = f.eq(k, v);
    return f;
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    if (ops.length) retryTimer = setTimeout(flush, 30_000);
  }

  /** Send the outbox, oldest first. Stops at the first network error and retries later. */
  function flush() {
    if (flushing || !user || !ops.length || !navigator.onLine) return flushing;
    flushing = (async () => {
      let sent = 0;
      while (ops.length && user && navigator.onLine) {
        const op = ops[0];
        // Points at a row whose insert was refused? Drop it quietly.
        if ([op.match, op.row, op.patch].some((o) => o && REFS.some((k) => isTemp(o[k])))
            && !ops.some((o) => o.kind === "insert" && refersTo(op, o.temp))) {
          ops.shift();
          continue;
        }
        sending = op;
        const res = await Promise.race([send(op), timeout(WRITE_TIMEOUT_MS)]).catch((error) => ({ error }));
        sending = null;
        if (res.error && isNetworkError(res.error)) break;
        ops.shift();
        sent++;
        if (res.error) {
          toast(tr("Couldn't save: ") + res.error.message);
        } else if (op.kind === "insert") {
          const real = res.data.id;
          idMap[op.temp] = real;
          // later changes in the outbox now point at the real row
          for (const o of ops) for (const part of ["match", "row", "patch"]) {
            if (o[part]) for (const k of REFS) if (o[part][k] === op.temp) o[part][k] = real;
          }
          emit("inserted", op.temp, res.data);
        }
        await persist();
        emit("status");
      }
      if (sent) emit("synced");
    })().finally(() => {
      flushing = null;
      scheduleRetry();
    });
    return flushing;
  }

  window.addEventListener("online", () => { emit("status"); flush(); });
  window.addEventListener("offline", () => emit("status"));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flush(); });

  return {
    start, stop, select, insert, update, remove, flush,
    /** The real id for a temporary one that has since reached the server (else the id itself). */
    resolve,
    /** Number of changes waiting to be sent. */
    pending: () => ops.length,
    /** "inserted" (temp, row), "synced" (), "status" () */
    on(name, fn) { listeners[name].add(fn); },
  };
}
