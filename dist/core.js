// core/src/apply.ts
import { hexToU8a as hexToU8a3, u8aConcat as u8aConcat3, u8aToHex as u8aToHex3 } from "@polkadot/util";

// core/src/calls.ts
import { hexToU8a as hexToU8a2 } from "@polkadot/util";

// core/src/engine.ts
import { Api, Block, Blockchain } from "@acala-network/chopsticks-core";
import { stringToU8a as stringToU8a2, u8aConcat as u8aConcat2, u8aToHex as u8aToHex2 } from "@polkadot/util";

// core/src/guard.ts
import { WsProvider } from "@polkadot/rpc-provider";
var ARCHIVE = "wss://archive.chain.opentensor.ai:443";
var READ_METHODS = /* @__PURE__ */ new Set([
  "state_getStorage",
  "state_queryStorageAt",
  "state_getKeysPaged",
  "state_getMetadata",
  "state_getRuntimeVersion",
  "chain_getBlockHash",
  "chain_getHeader",
  "chain_getBlock",
  "chain_getFinalizedHead",
  "system_properties",
  "system_chain"
]);
var NoBlock = class extends Error {
  name = "NoBlock";
};
var RefusedUpstream = class extends Error {
  name = "RefusedUpstream";
};
var OfflineRead = class extends Error {
  name = "OfflineRead";
  /** the storage key nobody can answer for */
  key;
  constructor(message, key2) {
    super(message);
    this.key = key2;
  }
};
var NodeUnavailable = class extends Error {
  name = "NodeUnavailable";
};
var THROTTLED = /work limit|rate limit|too many requests|\b429\b/i;
var GONE = /state already discarded|unknown ?block|header was not found/i;
var LOST = /disconnected|timeout|no response|not connected|websocket/i;
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var MAX_IN_FLIGHT = 3;
var CALM = 8;
var MAX_CALM = 256;
var Guard = class {
  endpoint;
  offline;
  requests = 0;
  throttled = 0;
  /** storage names of the runtime in use, so that a missing key can be named in words */
  nameOf;
  #upstream;
  #opening;
  #active = 0;
  #limit = MAX_IN_FLIGHT;
  #answered = 0;
  #calmAfter = CALM / 2;
  #pauses = 0;
  #resumeAt = 0;
  /** when the node last answered, or when we began to ask */
  #answeredAt = 0;
  #closed = false;
  #queue = [];
  #o;
  constructor(o = {}) {
    this.#o = o;
    this.endpoint = o.endpoint ?? ARCHIVE;
    this.offline = o.offline ?? false;
    this.#upstream = o.upstream;
  }
  async send(method, params) {
    if (!READ_METHODS.has(method)) {
      throw new RefusedUpstream(`dryfork never sends "${method}" to the real chain: it only reads from it`);
    }
    if (this.offline)
      throw new OfflineRead(`not in the snapshot: ${method} ${JSON.stringify(params).slice(0, 200)}`);
    return this.#withPatience(method, params);
  }
  /** Requests still waiting fail; none opens a new connection. */
  async close() {
    this.#closed = true;
    await this.#upstream?.disconnect?.();
    this.#upstream = void 0;
    this.#opening = void 0;
  }
  async #withPatience(method, params) {
    if (!this.#active && !this.#queue.length) this.#answeredAt = Date.now();
    for (let i = 1; ; i++) {
      await this.#enter();
      try {
        for (let ms = this.#resumeAt - Date.now(); ms > 0; ms = this.#resumeAt - Date.now()) await sleep(ms);
        this.#checkPatience();
        const up = await this.#open();
        this.requests++;
        const answer = await up.send(method, params);
        this.#answeredAt = Date.now();
        this.#calm();
        return answer;
      } catch (e) {
        if (e instanceof OfflineRead) {
          const name = e.key && this.nameOf?.(e.key);
          throw name ? new OfflineRead(e.message.replace(e.key, `${name} (${e.key})`), e.key) : e;
        }
        const text2 = String(e?.message ?? e);
        if (GONE.test(text2))
          throw new NoBlock(
            `${this.endpoint} does not hold the state of that block (${text2.slice(0, 120)}). Past blocks need an archive node; the default, ${ARCHIVE}, is one`
          );
        const busy = THROTTLED.test(text2);
        if (e instanceof NodeUnavailable || !busy && !LOST.test(text2)) throw e;
        if (busy) this.#slowDown(Number(/"retry_after_ms":\s*(\d+)/.exec(text2)?.[1] ?? 0));
        else await sleep(Math.min(15e3, (this.#o.pause ?? 1e3) * i));
      } finally {
        this.#leave();
      }
    }
  }
  /** One limit for all requests together: each waiting one fails at its turn, instead of starting its own count. */
  #checkPatience() {
    if (this.#closed) throw new NodeUnavailable("the connection was closed");
    const patience = this.#o.patience ?? 4 * 6e4;
    if (Date.now() - this.#answeredAt <= patience) return;
    throw new NodeUnavailable(`${this.endpoint} has not answered for ${Math.round(patience / 1e3)} s`);
  }
  /** the node asked for a break: everybody waits, and one request at a time goes on after it */
  #slowDown(hint) {
    this.throttled++;
    this.#limit = 1;
    this.#answered = 0;
    if (this.#resumeAt > Date.now()) return;
    this.#pauses++;
    this.#calmAfter = Math.min(MAX_CALM, this.#calmAfter * 2);
    const ms = Math.max(hint, Math.min(6e4, (this.#o.pause ?? 1e3) * 2 ** (this.#pauses - 1)));
    this.#resumeAt = Date.now() + ms;
    this.#o.onWait?.(ms / 1e3, "the public node asked us to slow down");
  }
  #calm() {
    this.#pauses = 0;
    if (this.#limit === MAX_IN_FLIGHT || ++this.#answered < this.#calmAfter) return;
    this.#answered = 0;
    this.#limit++;
    this.#leave(0);
  }
  async #open() {
    if (this.#upstream) return this.#upstream;
    this.#opening ??= (async () => {
      const ws = new WsProvider(this.endpoint, 3e3, void 0, 6e4);
      let timer;
      try {
        await Promise.race([
          ws.isReady,
          new Promise((_, no) => {
            timer = setTimeout(() => no(new Error("timeout while connecting")), 2e4);
          })
        ]);
      } catch (e) {
        this.#opening = void 0;
        await ws.disconnect().catch(() => {
        });
        throw e;
      } finally {
        clearTimeout(timer);
      }
      this.#upstream = ws;
      return this.#upstream;
    })();
    return this.#opening;
  }
  async #enter() {
    if (this.#active < this.#limit) {
      this.#active++;
      return;
    }
    await new Promise((r) => this.#queue.push(r));
  }
  /** give back a place and let in as many waiting requests as the limit allows */
  #leave(places = 1) {
    this.#active -= places;
    while (this.#active < this.#limit && this.#queue.length) {
      this.#active++;
      this.#queue.shift()();
    }
  }
};

// core/src/keys.ts
import { compactStripLength, hexToU8a, stringToU8a, u8aConcat, u8aToHex } from "@polkadot/util";
import { blake2AsU8a, xxhashAsU8a } from "@polkadot/util-crypto";
var RUNTIME_CODE = "0x3a636f6465";
var HASHERS = {
  Identity: (b) => b,
  Twox64Concat: (b) => u8aConcat(xxhashAsU8a(b, 64), b),
  Twox128: (b) => xxhashAsU8a(b, 128),
  Twox256: (b) => xxhashAsU8a(b, 256),
  Blake2_128: (b) => blake2AsU8a(b, 128),
  Blake2_128Concat: (b) => u8aConcat(blake2AsU8a(b, 128), b),
  Blake2_256: (b) => blake2AsU8a(b, 256)
};
var u16le = (n) => new Uint8Array([n & 255, n >> 8]);
var u32le = (n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
var u64le = (n) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
};
var toNumber = (h) => {
  if (!h || h.length <= 2) return 0;
  return Number(BigInt(`0x${h.slice(2).match(/../g).reverse().join("")}`));
};
var compactAt = (u, o) => {
  const b = (i) => u[o + i] ?? 0;
  const mode = b(0) & 3;
  if (mode === 0) return [o + 1, b(0) >> 2];
  if (mode === 1) return [o + 2, (b(0) | b(1) << 8) >> 2];
  if (mode === 2) return [o + 4, (b(0) | b(1) << 8 | b(2) << 16 | b(3) * 2 ** 24) >>> 2];
  throw new Error("compact number too large");
};
var stored = (raw) => {
  const u = hexToU8a(raw ?? "0x00");
  const [start, count] = compactAt(u, 0);
  return { view: new DataView(u.buffer, u.byteOffset, u.length), start, count };
};
var listOf = (size, read) => (raw) => {
  const { view, start, count } = stored(raw);
  return Array.from({ length: count }, (_, i) => read(view, start + size * i));
};
var u16List = listOf(2, (v, at) => v.getUint16(at, true));
var u64List = listOf(8, (v, at) => v.getBigUint64(at, true));
var boolList = listOf(1, (v, at) => v.getUint8(at) === 1);
var toBig = (h) => !h || h.length <= 2 ? 0n : BigInt(`0x${h.slice(2).match(/../g).reverse().join("")}`);
var compactOf = (n) => n < 64 ? new Uint8Array([n << 2]) : n < 16384 ? new Uint8Array([(n << 2 | 1) & 255, n >> 6]) : u32le(n * 4 + 2);
var stripLength = (u) => u8aToHex(compactStripLength(u)[1]);
var MECHANISM_STEP = 4096;
var mechanismIndexes = (netuid, mechanisms) => Array.from({ length: Math.max(1, mechanisms) }, (_, m) => netuid + MECHANISM_STEP * m);
var mapPrefix = (pallet, name) => u8aConcat(xxhashAsU8a(stringToU8a(pallet), 128), xxhashAsU8a(stringToU8a(name), 128));
function makeEntry(pallet, name, parts, hashers, { keyTypeId = null, valueTypeId = null, fallback = null } = {}) {
  const base = mapPrefix(pallet, name);
  const under = (...values) => u8aToHex(u8aConcat(base, ...values.map((v, i) => HASHERS[hashers[i]](v))));
  return {
    full: `${pallet}.${name}`,
    pallet,
    name,
    parts,
    prefix: u8aToHex(base),
    keyTypeId,
    valueTypeId,
    fallback,
    under,
    key: (...values) => {
      if (values.length !== parts.length) throw new Error(`${pallet}.${name} takes ${parts.length} key parts`);
      return under(...values);
    }
  };
}
function readEntries(registry) {
  const meaning = (id) => {
    const def = registry.lookup.getTypeDef(id);
    const label = `${def.lookupName ?? ""} ${registry.lookup.getSiType(id).path.map(String).join("::")}`;
    if (/NetUidStorageIndex/.test(label)) return "mech";
    if (/NetUid/.test(label)) return "net";
    if (/MechId/.test(label)) return "mid";
    if (/AccountId32/.test(def.type + label)) return "acct";
    return def.type;
  };
  const out = /* @__PURE__ */ new Map();
  for (const pallet of registry.metadata.pallets) {
    if (pallet.storage.isNone) continue;
    const storage = pallet.storage.unwrap();
    for (const item of storage.items) {
      let parts = [];
      let hashers = [];
      let id = null;
      if (item.type.isMap) {
        const map = item.type.asMap;
        id = map.key;
        hashers = map.hashers.map((h) => h.type);
        parts = hashers.length > 1 ? registry.lookup.getSiType(id).def.asTuple.map(meaning) : [meaning(id)];
      }
      const e = makeEntry(storage.prefix.toString(), item.name.toString(), parts, hashers, {
        keyTypeId: id,
        valueTypeId: item.type.isMap ? item.type.asMap.value : item.type.asPlain,
        fallback: item.modifier.isOptional ? null : item.fallback.toHex()
      });
      out.set(e.full, e);
    }
  }
  return out;
}

// core/src/store.ts
var MAP_LENGTH = 66;
var PAGE = 1e3;
var answered = (got, key2) => {
  const value = got.get(key2);
  if (value === void 0) throw new Error(`the node left a key out of its answer: ${key2}`);
  return value;
};
var firstAbove = (sorted, cursor) => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = lo + hi >> 1;
    if (sorted[mid] > cursor) hi = mid;
    else lo = mid + 1;
  }
  return lo;
};
var Store = class {
  guard;
  hash;
  kv = /* @__PURE__ */ new Map();
  /** reads that failed, kept because the engine passes on their text only */
  failures = [];
  /** reads the loader did not foresee; each one costs a round trip */
  misses = [];
  /** called before a missed key is fetched, so that its relatives can come along in the same request */
  onMiss;
  #prefixes = /* @__PURE__ */ new Map();
  #after = /* @__PURE__ */ new Map();
  #ranges = [];
  constructor(guard, hash) {
    this.guard = guard;
    this.hash = hash;
  }
  has(key2) {
    return this.kv.has(key2) || this.covering(key2) !== void 0;
  }
  /** the loaded prefix that contains this key or prefix, if there is one */
  covering(key2) {
    for (let n = MAP_LENGTH; n <= key2.length; n += 2) {
      const p = key2.slice(0, n);
      if (this.#prefixes.has(p)) return p;
    }
    return void 0;
  }
  /** every stored key below a prefix that was loaded whole */
  under(prefix) {
    let list2 = this.#prefixes.get(prefix);
    if (!list2) {
      if (!this.#prefixes.has(prefix)) throw new Error(`prefix was never loaded: ${prefix}`);
      list2 = [...this.kv].filter(([k, v]) => v !== null && k.startsWith(prefix)).map(([k]) => k);
      list2.sort();
      this.#prefixes.set(prefix, list2);
    }
    return list2;
  }
  async loadKeys(keys) {
    const todo = [...new Set(keys)].filter((k) => !this.has(k));
    const jobs = [];
    for (let i = 0; i < todo.length; i += PAGE) {
      const part = todo.slice(i, i + PAGE);
      jobs.push(
        this.guard.send("state_queryStorageAt", [part, this.hash]).then((r) => {
          const got = new Map(r[0]?.changes ?? []);
          for (const k of part) this.kv.set(k, answered(got, k));
        })
      );
    }
    await Promise.all(jobs);
    return todo.length;
  }
  /** Load all keys below a prefix with their values, plus the first key after it. Returns -1 above `max`. */
  async loadPrefix(prefix, max = 2e4) {
    if (this.covering(prefix)) return 0;
    const map = prefix.slice(0, MAP_LENGTH);
    const found = [];
    let cursor = prefix;
    let next;
    for (; ; ) {
      const page = await this.guard.send("state_getKeysPaged", [map, PAGE, cursor, this.hash]);
      const outside = page.findIndex((k) => !k.startsWith(prefix));
      for (const k of outside < 0 ? page : page.slice(0, outside)) found.push(k);
      if (outside >= 0) next = page[outside];
      if (next !== void 0 || page.length < PAGE) break;
      if (found.length >= max) return -1;
      cursor = page.at(-1);
    }
    await this.loadKeys(found);
    this.#prefixes.set(prefix, found.sort());
    if (next) this.#after.set(prefix, next);
    return found.length;
  }
  async get(key2) {
    const known = this.kv.get(key2);
    if (known !== void 0) return known;
    if (this.covering(key2)) return null;
    this.misses.push({ kind: "get", key: key2 });
    try {
      await this.onMiss?.(key2).catch((e) => {
        if (!(e instanceof OfflineRead)) throw e;
      });
      await this.loadKeys([key2]);
    } catch (e) {
      this.failures.push(e);
      throw e;
    }
    return this.kv.get(key2) ?? null;
  }
  /**
   * Keys of a map that follow a cursor, in the chain's order. The cursor need not exist. The answer may be
   * shorter than `count`, but it is empty only at the end of `prefix`, never at the end of what we loaded.
   */
  async page(prefix, count, cursor) {
    const pick = (list2) => {
      const i = firstAbove(list2, cursor);
      return list2.slice(i, i + count).filter((k) => k.startsWith(prefix));
    };
    const whole2 = this.covering(prefix);
    if (whole2) return pick(this.under(whole2));
    const part = this.covering(cursor);
    if (part) {
      const keys = pick(this.under(part));
      const next = this.#after.get(part);
      if (keys.length < count && next?.startsWith(prefix)) keys.push(next);
      return keys;
    }
    return pick((await this.#range(prefix, cursor)).keys);
  }
  async #range(map, cursor) {
    const known = this.#ranges.find((r) => r.map === map && cursor >= r.from && (cursor < r.to || r.end));
    if (known) return known;
    this.misses.push({ kind: "scan", key: cursor });
    const keys = await this.guard.send("state_getKeysPaged", [map, PAGE, cursor, this.hash]);
    await this.loadKeys(keys);
    const range = { map, from: cursor, to: keys.at(-1) ?? cursor, end: keys.length < PAGE, keys };
    this.#ranges.push(range);
    return range;
  }
  /** load ahead the part of a big map that follows a cursor */
  async loadRange(map, cursor) {
    const before = this.misses.length;
    const { keys } = await this.#range(map, cursor);
    this.misses.length = before;
    return keys.slice(firstAbove(keys, cursor));
  }
  toData() {
    return {
      kv: [...this.kv],
      prefixes: [...this.#prefixes.keys()],
      after: Object.fromEntries(this.#after),
      ranges: this.#ranges
    };
  }
  fromData(d) {
    for (const [k, v] of d.kv) this.kv.set(k, v);
    for (const p of d.prefixes) this.#prefixes.set(p, void 0);
    for (const [k, v] of Object.entries(d.after)) this.#after.set(k, v);
    this.#ranges = d.ranges;
    return this;
  }
};

// core/src/layer.ts
var DELETED = "Deleted";
var Layer = class _Layer {
  store;
  changes;
  #sorted = /* @__PURE__ */ new Map();
  constructor(store, changes = /* @__PURE__ */ new Map()) {
    this.store = store;
    this.changes = changes;
  }
  fork(diff = []) {
    return new _Layer(this.store, new Map(this.changes)).apply(diff);
  }
  apply(diff) {
    for (const [key2, raw] of diff) {
      const value = raw && raw !== DELETED ? raw : null;
      const before = this.changes.get(key2);
      if (before === void 0 || before === null !== (value === null))
        this.#sorted.delete(key2.slice(0, MAP_LENGTH));
      this.changes.set(key2, value);
    }
    return this;
  }
  deleted(key2) {
    return this.changes.get(key2) === null;
  }
  async get(key2, _cache) {
    const own = this.changes.get(key2);
    if (own !== void 0) return own ?? DELETED;
    return await this.store.get(key2) ?? void 0;
  }
  getMany(keys, _cache) {
    return Promise.all(keys.map((k) => this.get(k)));
  }
  async findNextKey(prefix, cursor, best) {
    let remote;
    let at = cursor;
    do {
      remote = (await this.store.page(prefix, 1, at))[0];
      if (remote) at = remote;
    } while (remote && this.changes.get(remote) === null);
    const candidates = [remote, this.#ownNext(prefix, cursor), best].filter((k) => k !== void 0);
    return candidates.sort()[0];
  }
  async getKeysPaged(prefix, count, cursor) {
    const out = [];
    let at = !cursor || cursor === "0x" ? prefix : cursor;
    while (out.length < count) {
      const key2 = await this.findNextKey(prefix, at);
      if (!key2) break;
      out.push(key2);
      at = key2;
    }
    return out;
  }
  async mergeInto(into) {
    for (const [k, v] of this.changes) into[k] = v;
  }
  #ownNext(prefix, cursor) {
    const map = prefix.slice(0, MAP_LENGTH);
    let keys = this.#sorted.get(map);
    if (!keys) {
      keys = [...this.changes].filter(([k, v]) => v !== null && k.startsWith(map)).map(([k]) => k);
      keys.sort();
      this.#sorted.set(map, keys);
    }
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (keys[mid] > cursor) hi = mid;
      else lo = mid + 1;
    }
    const key2 = keys[lo];
    return key2?.startsWith(prefix) ? key2 : void 0;
  }
};

// core/src/engine.ts
var StoreProvider = class {
  hasSubscriptions = false;
  isReady = Promise.resolve();
  guard;
  store;
  constructor(guard, store) {
    this.guard = guard;
    this.store = store;
  }
  on() {
    return () => {
    };
  }
  async connect() {
  }
  async disconnect() {
  }
  async send(method, p) {
    try {
      return await this.#answer(method, p);
    } catch (e) {
      this.store.failures.push(e);
      throw e;
    }
  }
  async #answer(method, p) {
    const { store } = this;
    if (method === "state_getStorage" && p[1] === store.hash) return store.get(p[0]);
    if (method === "state_getKeysPaged" && p[3] === store.hash) return store.page(p[0], p[1], p[2] ?? p[0]);
    if (method === "state_queryStorageAt" && p[1] === store.hash) {
      const changes = await Promise.all(p[0].map(async (k) => [k, await store.get(k)]));
      return [{ block: store.hash, changes }];
    }
    return this.guard.send(method, p);
  }
};
async function openFork({
  block,
  guard = new Guard(),
  cache,
  sibling,
  chain: how
}) {
  const hash = await guard.send("chain_getBlockHash", [block]);
  if (!hash) throw new NoBlock(`block ${block} does not exist yet`);
  const store = new Store(guard, hash);
  await cache?.load(store);
  if (sibling && !store.kv.has(RUNTIME_CODE)) {
    const { specVersion } = await guard.send("state_getRuntimeVersion", [hash]);
    if (specVersion === sibling.spec) store.kv.set(RUNTIME_CODE, await sibling.store.get(RUNTIME_CODE));
  }
  const chain = new Blockchain({
    api: new Api(new StoreProvider(guard, store)),
    buildBlockMode: "Manual",
    inherentProviders: [],
    header: { hash, number: block },
    mockSignatureHost: true,
    allowUnresolvedImports: true,
    maxMemoryBlockCount: 100,
    registeredTypes: {},
    ...how
  });
  const base = chain.head;
  const known = await describe(base);
  guard.nameOf = (key2) => known.byPrefix.get(key2.slice(0, MAP_LENGTH))?.full;
  return { guard, store, chain, base, layer: new Layer(store), block, hash, ...known };
}
async function mainnetBlock(guard, number) {
  const hash = await guard.send("chain_getBlockHash", [number]);
  if (!hash) throw new NoBlock(`block ${number} does not exist yet`);
  const { block } = await guard.send("chain_getBlock", [hash]);
  return { number, hash, header: block.header, extrinsics: block.extrinsics };
}
var blockOn = (f, layer, number = f.block, hash = f.hash) => new Block(f.chain, number, hash, f.base, {
  header: void 0,
  extrinsics: [],
  storage: layer
});
async function ask(f, block, method, args) {
  try {
    return await block.call(method, args);
  } catch (e) {
    throw readFailure(f, e) ?? e;
  }
}
var readFailure = (f, e) => {
  const text2 = String(e?.message ?? e);
  return f.store.failures.findLast((x) => x === e || x.message !== "" && text2.includes(x.message));
};
var stored2 = async (layer, key2) => {
  const v = await layer.get(key2);
  return !v || v === "Deleted" ? null : v;
};
var effective = async (f, layer, name, ...parts) => {
  const e = f.entry(name);
  return await stored2(layer, e.key(...parts)) ?? e.fallback;
};
async function withRuntime(f, code) {
  const layer = f.layer.fork([[RUNTIME_CODE, code]]);
  const base = new Block(f.chain, f.block, f.hash, void 0, {
    header: void 0,
    extrinsics: [],
    storage: layer
  });
  return { ...f, base, layer, ...await describe(base) };
}
async function describe(base) {
  const registry = await base.registry;
  const entries = readEntries(registry);
  return {
    spec: (await base.runtimeVersion).specVersion,
    registry,
    entries,
    byPrefix: new Map([...entries.values()].map((e) => [e.prefix, e])),
    has: (name) => entries.has(name.includes(".") ? name : `SubtensorModule.${name}`),
    entry: (name) => {
      const e = entries.get(name.includes(".") ? name : `SubtensorModule.${name}`);
      if (!e) throw new Error(`this runtime has no storage called ${name}`);
      return e;
    }
  };
}
var placeholderHash = (n) => `0x${n.toString(16).padStart(64, "0")}`;
var AURA_LOG = "0x06";
var applied = (outcome) => outcome.startsWith("0x00");
async function buildBlock(f, parent, { like, transactions = [] } = {}) {
  const number = parent.number + 1;
  const read = async (name) => {
    const v = await parent.layer.get(f.entry(name).key());
    return v === "Deleted" ? void 0 : v;
  };
  let logs;
  let timestamp;
  if (like) {
    logs = like.header.digest.logs.filter((l) => l.startsWith(AURA_LOG));
    timestamp = like.extrinsics[0];
  } else {
    const slot = toNumber(await read("Aura.CurrentSlot")) + 1;
    logs = [u8aToHex2(u8aConcat2(new Uint8Array([6]), stringToU8a2("aura"), new Uint8Array([32]), u64le(slot)))];
    const now = toNumber(await read("Timestamp.Now")) + 12e3;
    timestamp = f.registry.createType("Extrinsic", (await f.base.meta).tx.timestamp.set(now)).toHex();
  }
  const zero = `0x${"00".repeat(32)}`;
  const header = f.registry.createType("Header", {
    parentHash: parent.hash,
    number,
    stateRoot: zero,
    extrinsicsRoot: zero,
    digest: { logs }
  });
  const work = new Block(
    f.chain,
    number,
    placeholderHash(number),
    blockOn(f, parent.layer, parent.number, parent.hash),
    {
      header,
      extrinsics: [],
      storage: parent.layer
    }
  );
  const keep = (diff2) => work.pushStorageLayer().setAll(diff2);
  keep((await ask(f, work, "Core_initialize_block", [header.toHex()])).storageDiff);
  const inherent = await ask(f, work, "BlockBuilder_apply_extrinsic", [timestamp]);
  if (!inherent.result.startsWith("0x0000"))
    throw new Error(`the runtime refused the timestamp: ${inherent.result}`);
  keep(inherent.storageDiff);
  const outcomes = [];
  for (const tx of transactions) {
    try {
      const r = await ask(f, work, "BlockBuilder_apply_extrinsic", [tx]);
      outcomes.push(r.result);
      if (applied(r.result)) keep(r.storageDiff);
    } catch (e) {
      if (readFailure(f, e)) throw e;
      outcomes.push(`cannot run here: ${String(e.message).slice(0, 160)}`);
    }
  }
  keep((await ask(f, work, "BlockBuilder_finalize_block", [])).storageDiff);
  const diff = new Map(Object.entries(await work.storageDiff()));
  return { number, layer: parent.layer.fork(diff), diff, outcomes };
}

// core/src/calls.ts
var storageName = (f, key2) => f.byPrefix.get(key2.slice(0, MAP_LENGTH))?.full ?? key2;
async function editOf(f, layer, label, key2, after, branch) {
  return { label, name: storageName(f, key2), key: key2, before: await stored2(layer, key2), after, branch };
}
var EXTRINSIC_INDEX = "0x3a65787472696e7369635f696e646578";
var PLACEHOLDER = new Uint8Array(64).fill(205);
PLACEHOLDER.set([222, 173, 190, 239]);
var errorName = (f, e) => {
  if (!e.isModule) return e.toString();
  const { section, name } = f.registry.findMetaError(e.asModule);
  return `${section}.${name}`;
};
function refusal(f, result) {
  const r = f.registry.createType("ApplyExtrinsicResult", result);
  if (r.isErr) return `invalid transaction: ${JSON.stringify(r.asErr.toHuman())}`;
  if (r.asOk.isOk) return null;
  return errorName(f, r.asOk.asErr);
}
function refusalIn(f, events, index) {
  if (!events) return "the block has no events";
  let done = false;
  for (const { phase, event } of f.registry.createType("Vec<EventRecord>", hexToU8a2(events))) {
    if (!phase.isApplyExtrinsic || phase.asApplyExtrinsic.toNumber() !== index) continue;
    if (event.section === "system" && event.method === "ExtrinsicSuccess") done = true;
    const inner = event.section === "sudo" && event.method === "Sudid" && event.data[0].isErr;
    const failed = event.section === "system" && event.method === "ExtrinsicFailed";
    if (!inner && !failed) continue;
    return errorName(f, inner ? event.data[0].asErr : event.data[0]);
  }
  return done ? null : "the block does not say what became of the transaction";
}
function sudoRefusal(f, diff) {
  const raw = diff.find(([k]) => k === f.entry("System.Events").key())?.[1];
  if (!raw) return null;
  for (const { event } of f.registry.createType("Vec<EventRecord>", hexToU8a2(raw))) {
    if (event.section !== "sudo" || event.method !== "Sudid" || !event.data[0].isErr) continue;
    return errorName(f, event.data[0].asErr);
  }
  return null;
}
async function impersonate(f, layer, from, call) {
  const account = await stored2(layer, f.entry("System.Account").key(hexToU8a2(from)));
  const nonce = account ? f.registry.createType("AccountInfo", hexToU8a2(account)).nonce : 0;
  const tx = f.registry.createType("GenericExtrinsic", call);
  tx.signFake(from, {
    blockHash: f.hash,
    genesisHash: f.hash,
    runtimeVersion: await f.base.runtimeVersion,
    nonce
  });
  tx.signature.set(PLACEHOLDER);
  return tx.toHex();
}
async function applyCall(f, layer, { from, call, lift = [] }) {
  const during = layer.fork(lift);
  const tx = await impersonate(f, during, from, call);
  const r = await ask(f, blockOn(f, during), "BlockBuilder_apply_extrinsic", [tx]);
  const error = refusal(f, r.result) ?? sudoRefusal(f, r.storageDiff);
  const system = f.entry("System.Number").prefix.slice(0, 34);
  const accounts = f.entry("System.Account").prefix;
  const wrote = r.storageDiff.filter(
    ([k]) => k !== EXTRINSIC_INDEX && (!k.startsWith(system) || k.startsWith(accounts))
  );
  return { error, wrote: error ? [] : wrote.map(([k, v]) => [k, v ?? null]) };
}

// core/src/errors.ts
var Usage = class extends Error {
  name = "Usage";
};
var Integrity = class extends Error {
  name = "Integrity";
};
var NothingToMeasure = class extends Error {
  name = "NothingToMeasure";
};
var ChainRefused = class extends Error {
  name = "ChainRefused";
  /** the chain's error, for example "subtensorModule.TxRateLimitExceeded" */
  reason;
  constructor(what, reason, hint = "") {
    super(`the chain refused ${what}: ${reason}${hint && `. ${hint}`}`);
    this.reason = reason;
  }
};
var Unsafe = class extends Error {
  name = "Unsafe";
};

// core/src/change.ts
var SPLIT_PARTS = ["burn", "recycle", "owner", "validator", "miner"];
var bad = (name, accepts, text2) => new Usage(`${name} takes ${accepts}, not "${text2}"`);
var oneOf = (words) => (text2) => Object.hasOwn(words, text2) ? words[text2] : void 0;
var onOff = oneOf({ on: true, off: false });
var whole = (text2) => /^\d{1,15}$/.test(text2) ? Number(text2) : void 0;
var list = (text2) => {
  const values = text2.split(",").map((t) => whole(t.trim()));
  return values.every((v) => v !== void 0) ? values : void 0;
};
var pair = (text2) => {
  const values = list(text2);
  return values?.length === 2 ? values : void 0;
};
var setting = (name, call, entry, timer, moves, accepts, parse, more = {}) => ({
  name,
  call,
  entry,
  timer,
  moves,
  sender: "owner",
  accepts,
  parse,
  args: (v) => [v],
  ...more
});
var ALL = "miners and validators";
var VALIDATORS = "validators only";
var SETTINGS = [
  setting(
    "epoch_consensus",
    "sudoSetEpochConsensus",
    "SubnetEpochConsensus",
    "EpochConsensus",
    ALL,
    "yuma or null",
    oneOf({ yuma: "Yuma", null: "Null" })
  ),
  setting(
    "activity_cutoff_factor",
    "sudoSetActivityCutoffFactor",
    "ActivityCutoffFactorMilli",
    "ActivityCutoffFactorMilli",
    ALL,
    "thousandths of a tempo, 1000 to 50000",
    whole
  ),
  setting(
    "mechanism_split",
    "sudoSetMechanismEmissionSplit",
    "MechanismEmissionSplit",
    null,
    ALL,
    "one share per mechanism with the sum 65535, for example 32767,32768",
    list
  ),
  setting("yuma3_enabled", "sudoSetYuma3Enabled", "Yuma3On", "Yuma3Enabled", VALIDATORS, "on or off", onOff),
  setting(
    "liquid_alpha_enabled",
    "sudoSetLiquidAlphaEnabled",
    "LiquidAlphaOn",
    "LiquidAlphaEnabled",
    VALIDATORS,
    "on or off",
    onOff
  ),
  setting(
    "liquid_alpha_consensus_mode",
    "sudoSetLiquidAlphaConsensusMode",
    "LiquidAlphaConsensusMode",
    "LiquidAlphaConsensusMode",
    VALIDATORS,
    "current, previous or auto",
    oneOf({ current: "Current", previous: "Previous", auto: "Auto" })
  ),
  setting(
    "alpha_values",
    "sudoSetAlphaValues",
    "AlphaValues",
    "AlphaValues",
    VALIDATORS,
    "low,high in 65535ths",
    pair,
    { args: (v) => v }
  ),
  setting(
    "bonds_moving_avg",
    "sudoSetBondsMovingAverage",
    "BondsMovingAverage",
    "BondsMovingAverage",
    VALIDATORS,
    "millionths, at most 975000 for an owner",
    whole
  ),
  setting(
    "bonds_penalty",
    "sudoSetBondsPenalty",
    "BondsPenalty",
    "BondsPenalty",
    VALIDATORS,
    "65535ths",
    whole
  ),
  setting("kappa", "sudoSetKappa", "Kappa", null, ALL, "65535ths", whole, { sender: "root" }),
  setting(
    "max_validators",
    "sudoSetMaxAllowedValidators",
    "MaxAllowedValidators",
    null,
    ALL,
    "a whole number",
    whole,
    { sender: "root" }
  )
];
var NOT_IN_AN_EPOCH = {
  tempo: "it changes how many blocks fill the pot, so before and after would not be the same kind of number",
  immunity_period: "it protects new slots from being replaced, and pays nobody",
  min_burn: "it sets the price of a registration",
  max_burn: "it sets the price of a registration",
  burn_half_life: "it sets the price of a registration",
  burn_increase_mult: "it sets the price of a registration",
  registration_allowed: "it opens or closes registration",
  max_regs_per_block: "it limits registrations",
  target_regs_per_interval: "it limits registrations",
  difficulty: "it sets the work of a registration",
  min_difficulty: "it sets the work of a registration",
  max_difficulty: "it sets the work of a registration",
  adjustment_alpha: "it sets the price of a registration",
  adjustment_interval: "it sets the price of a registration",
  serving_rate_limit: "it limits how often a miner may announce its address",
  weights_rate_limit: "it limits how often a validator may set weights",
  weights_version: "it is checked when weights are set, not in the epoch",
  min_allowed_weights: "it is checked when weights are set, not in the epoch",
  max_weights_limit: "it is checked when weights are set, not in the epoch",
  commit_reveal_weights_enabled: "it is used when weights are set, not in the epoch",
  transfers_enabled: "it allows or stops transfers of stake"
};
var parseSetting = (text2, body) => {
  const at = body.indexOf("=");
  if (at < 1) throw new Usage(`--set needs name=value, not "${body}"`);
  const name = body.slice(0, at).trim();
  const typed = body.slice(at + 1).trim();
  const found = SETTINGS.find((s) => s.name === name);
  if (!found) {
    const why = Object.hasOwn(NOT_IN_AN_EPOCH, name) ? NOT_IN_AN_EPOCH[name] : void 0;
    if (why) throw new NothingToMeasure(`${name} cannot be measured in one epoch: ${why}`);
    throw new Usage(`unknown setting "${name}". Known: ${SETTINGS.map((s) => s.name).join(", ")}`);
  }
  const value = found.parse(typed);
  if (value === void 0) throw bad(name, found.accepts, typed);
  return { kind: "setting", text: text2, setting: found, value };
};
var parseSplit = (text2, body) => {
  const parts = {};
  for (const item of body.split(",")) {
    const [name, share, more] = item.split("=").map((t) => t.trim());
    if (!SPLIT_PARTS.includes(name) || !share || more !== void 0)
      throw new Usage(`--split takes ${SPLIT_PARTS.join(", ")} with a percent each, not "${item}"`);
    if (parts[name] !== void 0) throw new Usage(`--split names ${name} twice`);
    if (share !== "rest" && !(/^\d+(\.\d{1,6})?$/.test(share) && Number(share) <= 100))
      throw new Usage(`${name} needs a percent from 0 to 100 or "rest", not "${share}"`);
    parts[name] = share === "rest" ? "rest" : Number(share);
  }
  if (Object.values(parts).filter((p) => p === "rest").length !== 1)
    throw new Usage('exactly one part of --split must be "rest", so that the shares add up');
  return { kind: "split", text: text2, parts };
};
var parseSlot = (name, text2) => {
  const uid = whole(text2);
  if (uid === void 0 || uid > 65535) throw new Usage(`${name} needs a slot number, not "${text2}"`);
  return uid;
};
var parseStake = (text2, body) => {
  const m = /^(\d+)=([+-])(\d+)(?:\.(\d{1,9}))?$/.exec(body);
  if (!m) throw new Usage(`--stake needs slot=+TAO or slot=-TAO, for example 12=+100, not "${body}"`);
  const rao = BigInt(m[3]) * 1000000000n + BigInt((m[4] ?? "").padEnd(9, "0"));
  if (rao === 0n) throw new Usage("--stake needs an amount above 0");
  return { kind: "stake", text: text2, uid: parseSlot("--stake", m[1]), rao: m[2] === "-" ? -rao : rao };
};
var parseWeights = (text2, body) => {
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Usage('--weights needs a JSON file: {"validator": 12, "mechanism": 0, "weights": {"5": 0.25}}');
  }
  const rows = (Array.isArray(json) ? json : [json]).map((row) => {
    const { validator, mechanism = 0, weights } = row ?? {};
    const slot = (n) => Number.isInteger(n) && n >= 0 && n <= 65535;
    if (!slot(validator) || !slot(mechanism) || typeof weights !== "object" || !weights)
      throw new Usage('each row of --weights needs "validator" and "weights", and may name a "mechanism"');
    const entries = Object.entries(weights);
    for (const [uid, share] of entries) {
      if (!/^\d{1,5}$/.test(uid) || typeof share !== "number" || !(share >= 0) || !Number.isFinite(share))
        throw new Usage(`weight "${uid}": ${JSON.stringify(share)} is not a share of 0 or more for a slot`);
    }
    if (!entries.some(([, share]) => share > 0))
      throw new Usage(`the weights of validator ${validator} are all 0`);
    return { validator, mechanism, weights };
  });
  const seen = new Set(rows.map((r) => `${r.validator}/${r.mechanism}`));
  if (!rows.length || seen.size !== rows.length)
    throw new Usage("--weights needs one row per validator and mechanism");
  return { kind: "weights", text: text2, rows };
};
function parseChange(text2) {
  const m = /^--(set|split|silence|stake|weights)[ =]([\s\S]+)$/.exec(text2.trim());
  if (!m) throw new Usage(`not a change: "${text2}"`);
  const body = m[2].trim();
  const clean = `--${m[1]} ${body}`;
  if (m[1] === "set") return parseSetting(clean, body);
  if (m[1] === "split") return parseSplit(clean, body);
  if (m[1] === "stake") return parseStake(clean, body);
  if (m[1] === "weights") return parseWeights(clean, body);
  return { kind: "silence", text: clean, uid: parseSlot("--silence", body) };
}

// core/src/pots.ts
var ONE = 2n ** 64n - 1n;
var POT_ENTRIES = {
  miner: "PendingServerEmission",
  validator: "PendingValidatorEmission",
  root: "PendingRootAlphaDivs",
  owner: "PendingOwnerCut",
  gamma: "PendingGammaEmission"
};
async function readPots(f, layer, netuid) {
  const pots = {};
  for (const [pot, name] of Object.entries(POT_ENTRIES))
    pots[pot] = f.has(name) ? toBig(await stored2(layer, f.entry(name).key(u16le(netuid)))) : 0n;
  return pots;
}
async function readSplit(f, layer, netuid) {
  const values = u64List(await effective(f, layer, "SubnetEmissionWeights", u16le(netuid)));
  if (values.length !== SPLIT_PARTS.length)
    throw new NothingToMeasure(`subnet ${netuid} has a split of ${values.length} parts, not 5`);
  const split = Object.fromEntries(SPLIT_PARTS.map((p, i) => [p, values[i]]));
  return { split, gamma: ONE - values.reduce((a, b) => a + b, 0n) };
}
var partsOf = (percent2) => BigInt(Math.round(percent2 * 1e6)) * ONE / 100000000n;
var percentOf = (parts) => Number(parts * 10000000n / ONE) / 1e5;
function newSplit(now, gamma, asked) {
  const out = { ...now };
  let rest;
  for (const part of SPLIT_PARTS) {
    const share = asked[part];
    if (share === "rest") rest = part;
    else if (share !== void 0) out[part] = partsOf(share);
  }
  if (!rest) throw new Usage('exactly one part of --split must be "rest"');
  out[rest] = 0n;
  out[rest] = ONE - gamma - SPLIT_PARTS.reduce((sum2, p) => sum2 + out[p], 0n);
  if (out[rest] < 0n) throw new Usage(`the shares add up to more than 100%: nothing is left for ${rest}`);
  return out;
}
var READABLE = ONE / 1000n;
function divideAgain(pots, old, next) {
  const untouched = old.miner + old.owner;
  let total = 0n;
  if (untouched >= READABLE) total = (pots.miner + pots.owner) * ONE / untouched;
  else if (old.validator >= READABLE) total = (pots.validator + pots.root) * ONE / old.validator;
  if (total === 0n)
    throw new NothingToMeasure("the split in force fills no pot, so there is nothing to divide again");
  if (pots.validator === 0n && old.validator > 0n && pots.root > 0n && next.validator !== old.validator)
    throw new NothingToMeasure(
      "root took the validators' whole share in this epoch, so its full part cannot be read from the pots"
    );
  const validator = pots.validator + total * next.validator / ONE - total * old.validator / ONE;
  if (validator < 0n)
    throw new NothingToMeasure("the validators' new share would not cover the part root took in this epoch");
  return {
    total,
    pots: {
      miner: total * next.miner / ONE,
      owner: total * next.owner / ONE,
      validator,
      root: pots.root,
      gamma: pots.gamma
    }
  };
}
var potEdits = (f, netuid, before, after) => Object.keys(POT_ENTRIES).filter((p) => before[p] !== after[p]).map((p) => ({ pot: p, key: f.entry(POT_ENTRIES[p]).key(u16le(netuid)), value: hex(u64le(after[p])) }));
var hex = (u) => `0x${[...u].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
var FILL_TOLERANCE = 5n;
function fillDistance(was, is, old, next) {
  const expected = divideAgain(was, old, next).pots;
  const off = ["miner", "owner", "validator", "root"].map((p) => {
    const d = is[p] - expected[p];
    return d < 0n ? -d : d;
  });
  return off.reduce((a, b) => a > b ? a : b, 0n);
}

// core/src/apply.ts
var ALICE = "0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d";
var RAO = 1000000000n;
var MECHANISM_EMISSION = 8;
var ZERO = `0x${"00".repeat(8)}`;
var TIMELOCKED = "TimelockedWeightCommits";
var Branches = class {
  f;
  control;
  changed;
  /** every write that is ours and not the chain's */
  edits = [];
  /** what the change under test wrote */
  wrote = [];
  /** entries hidden from an owner's call only, beside its timers: used when a real change is made again */
  putAside = [];
  constructor(f, start = f.layer) {
    this.f = f;
    this.control = start;
    this.changed = start;
  }
  async applyToBoth(label, key2, value) {
    this.edits.push(await editOf(this.f, this.control, label, key2, value, "both"));
    this.control = this.control.fork([[key2, value]]);
    this.changed = this.changed.fork([[key2, value]]);
  }
  async applyToChanged(label, key2, value) {
    this.edits.push(await editOf(this.f, this.changed, label, key2, value, "changed"));
    this.changed = this.changed.fork([[key2, value]]);
  }
  /** a call from any address, on the changed side, with some entries put aside while it runs */
  async callOnChanged(what, { from, call, lift = [] }, hint) {
    for (const { label, key: key2, value } of lift) {
      const edit = await editOf(this.f, this.changed, label, key2, value, "one call");
      if (edit.before !== edit.after) this.edits.push(edit);
    }
    const { error, wrote } = await applyCall(this.f, this.changed, {
      from,
      call,
      lift: lift.map(({ key: key2, value }) => [key2, value])
    });
    if (error) throw new ChainRefused(what, error, hint?.(error));
    const lifted = new Map(lift.map(({ key: key2, value }) => [key2, value]));
    const kept = wrote.filter(([k, v]) => !(lifted.has(k) && lifted.get(k) === v));
    for (const [key2, value] of kept)
      this.wrote.push({
        label: what,
        name: storageName(this.f, key2),
        key: key2,
        before: await stored2(this.changed, key2),
        after: value,
        branch: "changed"
      });
    this.changed = this.changed.fork(kept);
    return kept;
  }
};
var changesNothing = (f, wrote) => wrote.filter((w) => w.name.startsWith("SubtensorModule.") && !w.name.endsWith("LastRateLimitedBlock")).every((w) => (w.before ?? f.entries.get(w.name)?.fallback ?? null) === w.after);
var enumKey = (f, netuid, name) => {
  const e = f.entry("LastRateLimitedBlock");
  const type = f.registry.createLookupType(e.keyTypeId);
  return e.key(f.registry.createType(type, { OwnerHyperparamUpdate: [netuid, name] }).toU8a());
};
async function ownerOf(f, layer, netuid) {
  const owner = await stored2(layer, f.entry("SubnetOwner").key(u16le(netuid)));
  if (!owner) throw new Usage(`subnet ${netuid} has no owner`);
  return owner;
}
var admin = async (f, name) => {
  const call = (await f.base.meta).tx.adminUtils?.[name];
  if (!call) throw new Usage(`runtime ${f.spec} has no call adminUtils.${name}`);
  return call;
};
async function settingCall(f, layer, netuid, setting2, value) {
  const call = (await admin(f, setting2.call))(netuid, ...setting2.args(value));
  if (setting2.sender === "root") {
    const root = await stored2(layer, f.entry("Sudo.Key").key());
    if (!root) throw new Usage(`${setting2.name} can only be set by root, and this chain has no root key`);
    return { from: root, call: (await f.base.meta).tx.sudo.sudo(call), timer: null, wait: null };
  }
  const from = await ownerOf(f, layer, netuid);
  if (setting2.timer) return { from, call, timer: enumKey(f, netuid, setting2.timer), wait: "tempos" };
  const timer = f.entry("TransactionKeyLastBlock").key(hexToU8a3(from), u16le(netuid), u16le(MECHANISM_EMISSION));
  return { from, call, timer, wait: "mechanisms" };
}
async function splitCall(f, layer, netuid, next) {
  const call = (await admin(f, "sudoSetSubnetEmissionWeights"))(
    netuid,
    SPLIT_PARTS.map((_, i) => i),
    SPLIT_PARTS.map((p) => next[p].toString())
  );
  const from = await ownerOf(f, layer, netuid);
  return { from, call, timer: enumKey(f, netuid, "EmissionWeights"), wait: "split" };
}
var timersOf = (f, netuid, timer) => [
  {
    label: "freeze window before an epoch, off for this call",
    key: f.entry("AdminFreezeWindow").key(),
    value: "0x0000"
  },
  {
    label: "pending epoch, hidden for this call",
    key: f.entry("PendingEpochAt").key(u16le(netuid)),
    value: ZERO
  },
  ...timer ? [{ label: "wait since the owner's last change, off for this call", key: timer, value: null }] : []
];
async function hiddenWeights(f, layer, netuid) {
  const out = [];
  if (!f.has(TIMELOCKED)) return out;
  const mechanisms = toNumber(await effective(f, layer, "MechanismCountCurrent", u16le(netuid))) || 1;
  for (const i of mechanismIndexes(netuid, mechanisms)) {
    const prefix = f.entry(TIMELOCKED).under(u16le(i));
    out.push(...await layer.getKeysPaged(prefix, 1e3, prefix));
  }
  return out;
}
function withoutSender(raw, who) {
  const u = hexToU8a3(raw);
  let [o, count] = compactAt(u, 0);
  const keep = [];
  const total = count;
  for (; count > 0; count--) {
    const from = o;
    const [start, length] = compactAt(u, o + 40);
    o = start + length + 8;
    if (u8aToHex3(u.subarray(from, from + 32)) !== who) keep.push(u.subarray(from, o));
  }
  return {
    raw: keep.length ? u8aToHex3(u8aConcat3(compactOf(keep.length), ...keep)) : null,
    removed: total - keep.length
  };
}
async function activityCutoff(f, layer, netuid) {
  const tempo = toNumber(await effective(f, layer, "Tempo", u16le(netuid)));
  const factor = toNumber(await effective(f, layer, "ActivityCutoffFactorMilli", u16le(netuid)));
  return Math.max(1, Math.floor(factor * tempo / 1e3));
}
var hotkeyOf = async (f, layer, netuid, uid) => {
  const hotkey = await stored2(layer, f.entry("Keys").key(u16le(netuid), u16le(uid)));
  if (hotkey) return hotkey;
  const slots = toNumber(await stored2(layer, f.entry("SubnetworkN").key(u16le(netuid))));
  throw new Usage(`subnet ${netuid} has no slot ${uid}: its slots are 0 to ${slots - 1}`);
};
async function applyChange(b, netuid, change, { epochBlock = b.f.block + 1, now = b.f.block, dividePots = true } = {}) {
  const { f } = b;
  if (change.kind === "setting") {
    const { setting: setting2, value } = change;
    const { from, call, timer } = await settingCall(f, b.changed, netuid, setting2, value);
    const waiting = setting2.name === "epoch_consensus" ? await hiddenWeights(f, b.changed, netuid) : [];
    const lift = [...timersOf(f, netuid, timer), ...b.putAside];
    await b.callOnChanged(
      change.text,
      { from, call, lift },
      () => waiting.length ? "The mode cannot change while hidden weights wait to be revealed, and some always wait on a subnet with commit-reveal on; mainnet would refuse this call too" : `Accepted values: ${setting2.accepts}`
    );
    return;
  }
  if (change.kind === "split") return applySplit(b, netuid, change, dividePots);
  if (change.kind === "silence") return void await applySilence(b, netuid, change, epochBlock);
  if (change.kind === "stake") return void await applyStake(b, netuid, change);
  for (const row of change.rows) await applyWeights(b, netuid, row, now);
}
async function applySplit(b, netuid, change, dividePots) {
  const { f } = b;
  const { split: old, gamma } = await readSplit(f, b.changed, netuid);
  const next = newSplit(old, gamma, change.parts);
  const { from, call, timer } = await splitCall(f, b.changed, netuid, next);
  const send = () => b.callOnChanged(change.text, { from, call, lift: timersOf(f, netuid, timer) });
  if (!dividePots) {
    const pots = await readPots(f, b.changed, netuid);
    return { old, next, before: pots, after: pots, wrote: await send() };
  }
  const lastEpoch2 = toNumber(await stored2(b.changed, f.entry("LastEpochBlock").key(u16le(netuid))));
  const lastChange = toNumber(await stored2(b.changed, timer));
  if (lastChange > lastEpoch2) {
    const tempo = toNumber(await effective(f, b.changed, "Tempo", u16le(netuid)));
    throw new NothingToMeasure(
      `this pot was filled under two splits: the owner changed it in block ${lastChange}, after the epoch in block ${lastEpoch2}. The first epoch with one split is due about block ${lastEpoch2 + 2 * tempo}. Until then: --mode tempo`
    );
  }
  const before = await readPots(f, b.changed, netuid);
  const { total, pots: after } = divideAgain(before, old, next);
  const perBlock = toBig(await stored2(b.changed, f.entry("SubnetAlphaOutEmission").key(u16le(netuid))));
  const blocks = BigInt(f.block - lastEpoch2);
  const off = total - perBlock * blocks;
  if ((off < 0n ? -off : off) * 1000n > total)
    throw new NothingToMeasure(
      `the pots hold ${total} rao of output, but the chain made ${perBlock * blocks} in ${blocks} blocks, so they cannot be divided again`
    );
  const wrote = await send();
  for (const { pot, key: key2, value } of potEdits(f, netuid, before, after))
    await b.applyToChanged(`${pot} pot, divided again by the new split`, key2, value);
  return { old, next, before, after, wrote };
}
async function applySilence(b, netuid, { uid, text: text2 }, epochBlock) {
  const { f } = b;
  await hotkeyOf(f, b.changed, netuid, uid);
  const permits = boolList(await stored2(b.changed, f.entry("ValidatorPermit").key(u16le(netuid))));
  if (!permits[uid])
    throw new Usage(`slot ${uid} of subnet ${netuid} is not a validator, so it cannot go quiet`);
  const quietSince = epochBlock - await activityCutoff(f, b.changed, netuid) - 1;
  const mechanisms = toNumber(await effective(f, b.changed, "MechanismCountCurrent", u16le(netuid))) || 1;
  for (const i of mechanismIndexes(netuid, mechanisms)) {
    const key2 = f.entry("LastUpdate").key(u16le(i));
    const raw = await stored2(b.changed, key2);
    if (!raw) continue;
    const data = hexToU8a3(raw).slice();
    const [start, count] = compactAt(data, 0);
    if (uid >= count) continue;
    data.set(u64le(Math.max(0, quietSince)), start + 8 * uid);
    await b.applyToChanged(`${text2}: last weights of slot ${uid} moved past the cutoff`, key2, u8aToHex3(data));
  }
}
async function applyStake(b, netuid, change) {
  const { f } = b;
  const hotkey = await hotkeyOf(f, b.changed, netuid, change.uid);
  const tx = (await f.base.meta).tx.subtensorModule;
  if (change.rao > 0n) {
    const key2 = f.entry("System.Account").key(hexToU8a3(ALICE));
    const raw = await stored2(b.changed, key2);
    const account = f.registry.createType("AccountInfo", raw ? hexToU8a3(raw) : void 0);
    const data = { ...account.data.toJSON(), free: (change.rao + 10n * RAO).toString() };
    const funded = f.registry.createType("AccountInfo", {
      nonce: account.nonce,
      consumers: account.consumers,
      providers: Math.max(1, account.providers.toNumber()),
      sufficients: account.sufficients,
      data
    });
    await b.applyToBoth("test account funded, so that it can stake", key2, funded.toHex());
    await b.callOnChanged(change.text, {
      from: ALICE,
      call: tx.addStake(hotkey, netuid, change.rao.toString())
    });
    return;
  }
  const cold = await stored2(b.changed, f.entry("Owner").key(hexToU8a3(hotkey)));
  if (!cold) throw new Usage(`slot ${change.uid} has no coldkey`);
  const price = toBig(
    (await ask(f, blockOn(f, b.changed), "SwapRuntimeApi_current_alpha_price", [u8aToHex3(u16le(netuid))])).result
  );
  if (price === 0n) throw new NothingToMeasure(`subnet ${netuid} has no price for its alpha`);
  await b.callOnChanged(
    change.text,
    { from: cold, call: tx.removeStake(hotkey, netuid, (-change.rao * RAO / price).toString()) },
    () => `The stake is taken from the coldkey of slot ${change.uid} itself`
  );
}
async function applyWeights(b, netuid, row, now) {
  const { f } = b;
  const { validator, mechanism } = row;
  const mechanisms = toNumber(await effective(f, b.changed, "MechanismCountCurrent", u16le(netuid))) || 1;
  if (mechanism >= mechanisms)
    throw new Usage(`subnet ${netuid} has no mechanism ${mechanism}: it has ${mechanisms}`);
  const hotkey = await hotkeyOf(f, b.changed, netuid, validator);
  const index = netuid + MECHANISM_STEP * mechanism;
  const top = Math.max(...Object.values(row.weights));
  const list2 = Object.entries(row.weights).map(([uid, share]) => [Number(uid), Math.round(share / top * 65535)]).filter(([, w]) => w > 0).sort((x, y) => x[0] - y[0]);
  for (const [uid] of list2) await hotkeyOf(f, b.changed, netuid, uid);
  const text2 = `weights of validator ${validator}${mechanisms > 1 ? `, mechanism ${mechanism}` : ""}`;
  const hidden = toNumber(await effective(f, b.changed, "CommitRevealWeightsEnabled", u16le(netuid))) === 1;
  const permits = boolList(await stored2(b.changed, f.entry("ValidatorPermit").key(u16le(netuid))));
  if (!permits[validator])
    throw new NothingToMeasure(
      `slot ${validator} has no validator permit, so the epoch does not count its weights`
    );
  if (!hidden) {
    const version = await effective(f, b.changed, "WeightsVersionKey", u16le(netuid));
    await b.callOnChanged(text2, {
      from: hotkey,
      call: (await f.base.meta).tx.subtensorModule.setMechanismWeights(
        netuid,
        mechanism,
        list2.map(([uid]) => uid),
        list2.map(([, w]) => w),
        toBig(version).toString()
      ),
      lift: [
        {
          label: "wait between two weight updates, off for this call",
          key: f.entry("WeightsSetRateLimit").key(u16le(netuid)),
          value: ZERO
        }
      ]
    });
    return;
  }
  const rowKey = f.entry("Weights").key(u16le(index), u16le(validator));
  const value = u8aToHex3(
    u8aConcat3(compactOf(list2.length), ...list2.flatMap(([uid, w]) => [u16le(uid), u16le(w)]))
  );
  const clock = f.entry("LastUpdate").key(u16le(index));
  const updated = u64List(await stored2(b.changed, clock));
  updated[validator] = BigInt(now);
  await b.applyToChanged(
    `validator ${validator} active now, as after sending weights`,
    clock,
    u8aToHex3(u8aConcat3(compactOf(updated.length), ...updated.map((v) => u64le(v))))
  );
  await b.applyToChanged(`${text2}, written directly because this subnet hides weights first`, rowKey, value);
  const prefix = f.entry(TIMELOCKED).under(u16le(index));
  for (const key2 of await b.changed.getKeysPaged(prefix, 1e3, prefix)) {
    const { raw, removed } = withoutSender(await stored2(b.changed, key2), hotkey);
    if (removed)
      await b.applyToChanged(
        `hidden weights of validator ${validator} removed: they would open in this block and overwrite the row`,
        key2,
        raw
      );
  }
}
async function largestValidator(f, layer, netuid) {
  const stake = u16List(await stored2(layer, f.entry("StakeWeight").key(u16le(netuid))));
  const permits = boolList(await stored2(layer, f.entry("ValidatorPermit").key(u16le(netuid))));
  const active = boolList(await stored2(layer, f.entry("Active").key(u16le(netuid))));
  let best = -1;
  stake.forEach((s, uid) => {
    if (permits[uid] && active[uid] && (best < 0 || s > stake[best])) best = uid;
  });
  if (best < 0) throw new NothingToMeasure(`subnet ${netuid} has no active validator`);
  return best;
}

// core/src/epochs.ts
import { u8aToHex as u8aToHex4 } from "@polkadot/util";
var key = (name, netuid) => u8aToHex4(mapPrefix("SubtensorModule", name)) + (netuid === void 0 ? "" : u8aToHex4(u16le(netuid)).slice(2));
async function readAt(guard, hash, keys) {
  const r = await guard.send("state_queryStorageAt", [keys, hash]);
  return new Map(r[0]?.changes ?? []);
}
async function finalizedHead(guard) {
  const hash = await guard.send("chain_getFinalizedHead", []);
  const header = await guard.send("chain_getHeader", [hash]);
  return { number: Number(header.number), hash };
}
async function subnets(guard, hash) {
  const prefix = key("NetworksAdded");
  const keys = await guard.send("state_getKeysPaged", [prefix, 1e3, prefix, hash]);
  return keys.map((k) => toNumber(`0x${k.slice(-4)}`)).sort((a, b) => a - b);
}
async function lastEpoch(guard, netuid, at) {
  const finalized = at === void 0 ? await finalizedHead(guard) : void 0;
  const head = finalized?.number ?? at;
  const hash = finalized?.hash ?? await guard.send("chain_getBlockHash", [head]);
  if (!hash) throw new NoBlock(`block ${head} does not exist yet`);
  const [exists, ran] = [key("NetworksAdded", netuid), key("LastMechansimStepBlock", netuid)];
  const got = await readAt(guard, hash, [exists, ran]);
  if (netuid === 0 || got.get(exists) !== "0x01") {
    const all = (await subnets(guard, hash)).filter((n) => n > 0);
    throw new Usage(
      `there is no subnet ${netuid} with an epoch at block ${head}. ${all.length} exist, from ${all[0]} to ${all.at(-1)}`
    );
  }
  const block = toNumber(got.get(ran));
  if (!block) throw new Usage(`subnet ${netuid} has not run an epoch yet`);
  return { block, head };
}
var plainText = (text2, max = 60) => {
  const clean = [...text2].filter((c) => !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(c)).join("").replace(/:(?=:)/g, ": ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}\u2026` : clean;
};

// core/src/loader.ts
import { hexToU8a as hexToU8a4, stringToU8a as stringToU8a3, u8aConcat as u8aConcat4, u8aToHex as u8aToHex5 } from "@polkadot/util";
var SMALL_MAPS = [
  "TimelockedWeightCommits",
  "RegistrationsThisBlock",
  "SubnetRootSellTao",
  "PendingBasketDeposits",
  "DeferredBasketRates",
  "HasMigrationRun",
  "MechWeightDelegateRetirementQueue",
  "MechWeightDelegatePurgeQueue",
  "MechWeightDelegateMoveQueue",
  "ChildkeyThresholdChecks",
  "Commitments.ChannelTimelockedIndex",
  "Commitments.ChannelMechanismPurgeQueue",
  "Commitments.ChannelSwapPendingHotkeys",
  "Commitments.ChannelNeuronPurgeQueue",
  "Lending.ShortClosedCountedThisBlock",
  "Lending.DebtIndexes",
  "Lending.Schedule",
  "Proxy.LastCallResult"
];
var WALKED = ["Keys", "Weights", "Bonds", "AlphaDividendsPerSubnet", "RootAlphaDividendsPerSubnet"];
var UNLISTED = [
  "0x3a7472616e73616374696f6e5f6c6576656c3a",
  "0x658faa385070e074c85bf6b568cf05555d7c12a3d71359f242a5e404830b1aee",
  "0x658faa385070e074c85bf6b568cf0555396cec59f418eabc5c59acdbc165c0ab",
  "0x658faa385070e074c85bf6b568cf055530984b521ebd84e7a9bf9b73d555c479",
  "0x658faa385070e074c85bf6b568cf0555227617e20e098645ac670870ccfb3d2e",
  "0x658faa385070e074c85bf6b568cf055517ff1828baa4389efccbdbad59b44bee",
  "0x658faa385070e074c85bf6b568cf0555fa931dd8961d6060849d15bb774f0c77",
  "0x06ab1217c54f732b3c94d7cefb23ba40",
  "0x26aa394eea5630e07c48ae0c9558cef7",
  "0x2013754dd003840aea66b349f8241e25"
];
var SHARES_MOVED = 490;
var [BLAKE, PLAIN] = ["Blake2_128Concat", "Identity"];
var BEFORE_V2 = [
  makeEntry("SubtensorModule", "Alpha", ["acct", "acct", "net"], [BLAKE, BLAKE, PLAIN]),
  makeEntry("SubtensorModule", "TotalHotkeyShares", ["acct", "net"], [BLAKE, PLAIN])
];
var ACCOUNT = 32;
var palletAccount = (text2) => {
  const u = new Uint8Array(ACCOUNT);
  u.set(stringToU8a3(text2));
  return u;
};
var ESCROW = palletAccount("modlsubtensrbeta/esc");
var subnetAccount = (netuid) => {
  const u = palletAccount("modlsubtensr");
  u.set(u16le(netuid), 12);
  return u;
};
var PULSE_WINDOW = [-1, 0, 1, 2, 3, 4, 5];
var slotsTogether = ({ byPrefix, store }) => async (key2) => {
  const e = byPrefix.get(key2.slice(0, MAP_LENGTH));
  if (e?.parts.length === 2 && ["net", "mech"].includes(e.parts[0]) && e.parts[1] === "u16")
    await store.loadPrefix(key2.slice(0, MAP_LENGTH + 4));
};
async function loadNextBlock(f, { layer = f.layer, block = f.block, netuids } = {}) {
  const { store } = f;
  const all = [...f.entries.values(), ...f.spec < SHARES_MOVED ? BEFORE_V2 : []];
  store.onMiss ??= slotsTogether(f);
  const next = block + 1;
  const at = (key2) => {
    const own2 = layer.changes.get(key2);
    return own2 !== void 0 ? own2 : store.kv.get(key2) ?? null;
  };
  const value = (name, ...parts) => f.has(name) ? at(f.entry(name).key(...parts)) : null;
  const num = (name, netuid) => toNumber(value(name, u16le(netuid)));
  const under = (prefix) => {
    const keys = store.under(prefix).filter((k) => !layer.changes.has(k));
    for (const [k, v] of layer.changes) if (v !== null && k.startsWith(prefix)) keys.push(k);
    return keys.sort();
  };
  await store.loadPrefix(f.entry("NetworksAdded").prefix);
  const live = under(f.entry("NetworksAdded").prefix).filter((k) => at(k) === "0x01").map((k) => toNumber(`0x${k.slice(-4)}`)).sort((a, b) => a - b);
  const everySubnet = [.../* @__PURE__ */ new Set([0, ...live])];
  const subnetSlots = Array.from({ length: Math.max(...everySubnet) + 1 }, (_, i) => i);
  const plain = all.filter(
    (e) => !e.parts.length && !/^(System\.(Events|ExtrinsicData)|Substrate)/.test(e.full)
  );
  const perSubnet = all.filter(
    (e) => e.parts.length === 1 && (e.parts[0] === "net" || e.parts[0] === "mech" || e.parts[0] === "u16" && e.pallet === "SubtensorModule")
  );
  await store.loadKeys([
    ...plain.map((e) => e.key()),
    ...perSubnet.flatMap(
      (e) => subnetSlots.flatMap(
        (i) => (e.parts[0] === "mech" ? mechanismIndexes(i, 2) : [i]).map((j) => e.key(u16le(j)))
      )
    )
  ]);
  const epochDue = (i) => {
    const tempo = num("Tempo", i);
    const asked = num("PendingEpochAt", i);
    if (i === 0 || tempo === 0) return false;
    return asked > 0 && next >= asked || num("BlocksSinceLastStep", i) > tempo || next - num("LastEpochBlock", i) >= tempo;
  };
  const due = netuids ?? live.filter(epochDue);
  const mechanisms = (i) => num("MechanismCountCurrent", i) || 1;
  const childQueue = f.has("PendingChildKeys") ? [f.entry("PendingChildKeys").under(u16le(0))] : [];
  await Promise.all([
    store.loadKeys(UNLISTED),
    ...childQueue.map((p) => store.loadPrefix(p)),
    ...SMALL_MAPS.filter((m) => f.has(m)).map((m) => store.loadPrefix(f.entry(m).prefix))
  ]);
  const indexes = (e, i) => e.parts[0] === "mech" ? mechanismIndexes(i, mechanisms(i)) : [i];
  await Promise.all(
    due.flatMap(
      (i) => WALKED.filter((m) => f.has(m)).flatMap((m) => {
        const e = f.entry(m);
        return indexes(e, i).map((j) => store.loadPrefix(e.under(u16le(j))));
      })
    )
  );
  const perSlot = all.filter(
    (e) => e.parts.length === 2 && (e.parts[0] === "net" || e.parts[0] === "mech") && ["u16", "u64", "mid"].includes(e.parts[1])
  );
  const second = (e, i) => {
    if (e.parts[1] === "mid") return [0, 1, 2].map((m) => new Uint8Array([m]));
    if (e.parts[1] === "u16") return Array.from({ length: num("SubnetworkN", i) + 1 }, (_, uid) => u16le(uid));
    const epoch = num("SubnetEpochIndex", i);
    return [-3, -2, -1, 0, 1].filter((d) => epoch + d >= 0).map((d) => u64le(epoch + d));
  };
  await store.loadKeys(
    due.flatMap(
      (i) => perSlot.flatMap(
        (e) => (e.parts[0] === "mech" ? mechanismIndexes(i, 2) : [i]).flatMap(
          (j) => second(e, i).map((s) => e.key(u16le(j), s))
        )
      )
    )
  );
  const commits = [];
  if (f.has("TimelockedWeightCommits")) {
    const e = f.entry("TimelockedWeightCommits");
    for (const key2 of under(e.prefix)) {
      const index = toNumber(`0x${key2.slice(MAP_LENGTH + 16, MAP_LENGTH + 20)}`);
      const epoch = toNumber(`0x${key2.slice(-16)}`);
      const data = hexToU8a4(at(key2));
      const view = new DataView(data.buffer, data.byteOffset, data.length);
      let [o, count] = compactAt(data, 0);
      for (; count > 0; count--) {
        const who = u8aToHex5(data.subarray(o, o + ACCOUNT));
        const [start, length] = compactAt(data, o + ACCOUNT + 8);
        o = start + length;
        commits.push({ netuid: index % MECHANISM_STEP, epoch, who, round: view.getBigUint64(o, true) });
        o += 8;
      }
    }
  }
  const pulse = (round) => f.has("Drand.Pulses") && round >= 0 ? [f.entry("Drand.Pulses").key(u64le(round))] : [];
  await store.loadKeys(commits.flatMap((c) => pulse(c.round)));
  const revealers = /* @__PURE__ */ new Map();
  for (const c of commits) {
    const wait = value("RevealPeriodEpochs", u16le(c.netuid)) ? num("RevealPeriodEpochs", c.netuid) : 1;
    const current = num("SubnetEpochIndex", c.netuid) + (due.includes(c.netuid) || epochDue(c.netuid) ? 1 : 0);
    if (c.epoch !== current - wait || !pulse(c.round).some((k) => at(k))) continue;
    if (!revealers.has(c.netuid)) revealers.set(c.netuid, /* @__PURE__ */ new Set());
    revealers.get(c.netuid).add(c.who);
  }
  const revealing = [...revealers.keys()];
  const own = all.filter((e) => e.pallet === "SubtensorModule");
  const isPair = (e) => e.parts.length === 2 && e.parts.includes("acct") && e.parts.includes("net");
  const perAccountAndSubnet = own.filter(isPair);
  const perAccount = own.filter((e) => e.parts.length === 1 && e.parts[0] === "acct");
  const perStake = own.filter(
    (e) => e.parts.length === 3 && e.parts.includes("net") && e.parts.filter((p) => p === "acct").length === 2
  );
  const pairKey = (e, who, i) => e.parts[0] === "acct" ? e.key(who, u16le(i)) : e.key(u16le(i), who);
  const stakeKey = (e, hot, cold, i) => {
    const accounts = [hot, cold];
    return e.key(...e.parts.map((p) => p === "net" ? u16le(i) : accounts.shift()));
  };
  const cohorts = /* @__PURE__ */ new Map();
  const cohort = (i) => cohorts.get(i) ?? cohorts.set(i, /* @__PURE__ */ new Set()).get(i);
  const busy = [.../* @__PURE__ */ new Set([...due, ...revealing])];
  const loadPeople = async (pick) => {
    const keys = [];
    for (const i of busy) {
      const known = cohort(i);
      for (const h of pick(i)) {
        if (known.has(h)) continue;
        known.add(h);
        const who = hexToU8a4(h);
        for (const e of perAccountAndSubnet) keys.push(pairKey(e, who, i), pairKey(e, who, 0));
        for (const e of perAccount) keys.push(e.key(who));
        for (const e of perStake) keys.push(stakeKey(e, who, ESCROW, 0));
      }
    }
    await store.loadKeys(keys);
  };
  await store.loadKeys(
    revealing.filter((i) => !due.includes(i)).flatMap(
      (i) => second({ parts: ["net", "u16"] }, i).flatMap((uid) => [
        f.entry("Keys").key(u16le(i), uid),
        ...mechanismIndexes(i, 2).map((j) => f.entry("Weights").key(u16le(j), uid))
      ])
    )
  );
  const hotkeys = /* @__PURE__ */ new Map();
  for (const i of busy) {
    const set = new Set(revealers.get(i));
    if (due.includes(i)) for (const k of under(f.entry("Keys").under(u16le(i)))) set.add(at(k));
    hotkeys.set(i, set);
  }
  await loadPeople((i) => hotkeys.get(i));
  const relatives = (i) => {
    const out = /* @__PURE__ */ new Set();
    for (const h of hotkeys.get(i)) {
      for (const name of ["ParentKeys", "ChildKeys"]) {
        const v = value(name, hexToU8a4(h), u16le(i));
        if (!v) continue;
        const data = hexToU8a4(v);
        let [o, count] = compactAt(data, 0);
        for (; count > 0; count--) {
          out.add(u8aToHex5(data.subarray(o + 8, o + 8 + ACCOUNT)));
          o += 8 + ACCOUNT;
        }
      }
    }
    return out;
  };
  for (let generation = 0; generation < 2; generation++) {
    for (const i of busy) for (const h of relatives(i)) hotkeys.get(i).add(h);
    await loadPeople((i) => hotkeys.get(i));
  }
  const stakes = [];
  await loadPeople((i) => {
    const out = /* @__PURE__ */ new Set();
    if (!due.includes(i)) return out;
    const owner = value("SubnetOwner", u16le(i));
    const ownerHotkey = value("SubnetOwnerHotkey", u16le(i));
    if (owner && ownerHotkey) {
      out.add(owner).add(ownerHotkey);
      stakes.push([ownerHotkey, owner, i]);
    }
    for (const h of hotkeys.get(i)) {
      const cold = value("Owner", hexToU8a4(h));
      if (!cold) continue;
      out.add(cold);
      stakes.push([h, cold, i]);
    }
    return out;
  });
  if (f.has("AutoStakeDestination")) {
    const direct = [...stakes];
    await loadPeople((i) => {
      const out = /* @__PURE__ */ new Set();
      for (const [, cold, netuid] of direct) {
        const target = netuid === i && value("AutoStakeDestination", hexToU8a4(cold), u16le(i));
        if (!target) continue;
        out.add(target);
        stakes.push([target, cold, i]);
      }
      return out;
    });
  }
  await store.loadKeys([
    ...stakes.flatMap(([hot, cold, i]) => perStake.map((e) => stakeKey(e, hexToU8a4(hot), hexToU8a4(cold), i))),
    ...live.map((i) => f.entry("System.Account").key(subnetAccount(i)))
  ]);
  if (f.has("PendingBasketDeposits")) {
    const e = f.entry("PendingBasketDeposits");
    const cursor = value("PendingBasketFlushCursor");
    const from = cursor ? stripLength(hexToU8a4(cursor)) : e.prefix;
    const turn = under(e.prefix).find((k) => k > from);
    if (turn) {
      const who = hexToU8a4(`0x${turn.slice(MAP_LENGTH + 32, MAP_LENGTH + 96)}`);
      await store.loadKeys([
        ...everySubnet.flatMap((i) => perAccountAndSubnet.map((p) => pairKey(p, who, i))),
        ...perAccount.map((p) => p.key(who)),
        ...everySubnet.flatMap((i) => perStake.map((p) => stakeKey(p, who, ESCROW, i)))
      ]);
      const escrow = perStake.filter((p) => p.parts[2] === "net");
      await Promise.all(escrow.map((p) => store.loadPrefix(p.under(who, ESCROW))));
    }
  }
  const sweep = value("AlphaV2MapLastKey");
  if (sweep && f.has("AlphaV2")) {
    const data = hexToU8a4(sweep);
    if (data[0] === 1) {
      const keys = await store.loadRange(f.entry("AlphaV2").prefix, stripLength(data.subarray(1)));
      const onRoot = keys.slice(0, 200).filter((k) => k.endsWith("0000"));
      if (f.has("StakingColdkeys")) {
        await store.loadKeys(
          onRoot.map((k) => f.entry("StakingColdkeys").key(hexToU8a4(`0x${k.slice(-68, -4)}`)))
        );
      }
    }
  }
  const lastRound = toNumber(value("Drand.LastStoredRound"));
  const oldestRound = toNumber(value("Drand.OldestStoredRound"));
  await store.loadKeys([
    ...PULSE_WINDOW.flatMap((d) => pulse(lastRound + d)),
    ...[0, 1, 2, 3].flatMap((d) => pulse(oldestRound + d)),
    ...f.has("Scheduler.Agenda") ? [0, 1, 2].map((d) => f.entry("Scheduler.Agenda").key(u32le(block + d))) : [],
    ...f.has("Ethereum.BlockHash") ? [-256, -255, -1, 0, 1].map(
      (d) => f.entry("Ethereum.BlockHash").key(u8aConcat4(u64le(block + d), new Uint8Array(24)))
    ) : []
  ]);
  const people = () => [...new Set([...cohorts.values()].flatMap((s) => [...s]))];
  const together = slotsTogether(f);
  store.onMiss = async (key2) => {
    await together(key2);
    const map = key2.slice(0, MAP_LENGTH);
    const e = f.byPrefix.get(map) ?? all.find((x) => x.prefix === map);
    if (!e || store.has(key2)) return;
    const rest = key2.slice(MAP_LENGTH);
    if (perAccountAndSubnet.includes(e)) {
      const [who, i] = e.parts[0] === "acct" ? [rest.slice(-68, -4), rest.slice(-4)] : [rest.slice(-64), rest.slice(0, 4)];
      const netuid = toNumber(`0x${i}`);
      await store.loadKeys([
        ...everySubnet.map((n) => pairKey(e, hexToU8a4(`0x${who}`), n)),
        ...[...cohort(netuid)].map((h) => pairKey(e, hexToU8a4(h), netuid))
      ]);
    } else if (perAccount.includes(e)) {
      await store.loadKeys([
        ...perAccount.map((p) => p.key(hexToU8a4(`0x${rest.slice(-64)}`))),
        ...people().map((h) => e.key(hexToU8a4(h)))
      ]);
    } else if (perStake.includes(e)) {
      const accounts = [];
      let netuid = 0;
      let o = 0;
      for (const part of e.parts) {
        const length = part === "net" ? 4 : 96;
        const text2 = rest.slice(o, o + length);
        o += length;
        if (part === "net") netuid = toNumber(`0x${text2}`);
        else accounts.push(hexToU8a4(`0x${text2.slice(-64)}`));
      }
      const [hot, cold] = accounts;
      await store.loadKeys([
        ...perStake.flatMap((p) => everySubnet.map((n) => stakeKey(p, hot, cold, n))),
        ...perStake.flatMap((p) => [...cohort(netuid)].map((h) => stakeKey(p, hexToU8a4(h), cold, netuid)))
      ]);
    }
  };
  return { live, due, revealing };
}
var FEW = 8;
function named(value, accounts, subnets2, name = "") {
  if (!value || typeof value !== "object") return;
  if (value.section && value.method && value.argsEntries) {
    for (const [arg, inner] of value.argsEntries) named(inner, accounts, subnets2, arg);
    return;
  }
  const type = value.toRawType?.() ?? "";
  if (type === "AccountId") accounts.add(value.toHex());
  else if (type === "u16" && /netuid/i.test(name)) subnets2.add(value.toNumber());
  else if (type.startsWith('{"_enum"')) named(value.value, accounts, subnets2, name);
  else if (value.isSome) named(value.unwrap(), accounts, subnets2, name);
  else if (Array.isArray(value) && value.length <= 1e3)
    for (const inner of value) named(inner, accounts, subnets2, name);
}
async function loadForTransactions(f, extrinsics) {
  const { store } = f;
  const all = [...f.entries.values()];
  const calls = [];
  const births = [];
  for (const raw of extrinsics) {
    const tx = f.registry.createType("Extrinsic", raw);
    const call = { people: /* @__PURE__ */ new Set(), subnets: /* @__PURE__ */ new Set([0]) };
    if (tx.isSigned) named(tx.signer, call.people, call.subnets);
    if (tx.isSigned && tx.era.isMortalEra) births.push(tx.era.asMortalEra.birth(f.block));
    named(tx.method, call.people, call.subnets);
    calls.push(call);
  }
  const ofOne = all.filter((e) => e.parts.length === 1 && e.parts[0] === "acct");
  const ofPair = all.filter(
    (e) => e.parts.length === 2 && e.parts.includes("acct") && ["net", "mech"].some((p) => e.parts.includes(p))
  );
  const ofStake = all.filter(
    (e) => e.parts.length === 3 && e.parts.includes("net") && e.parts.filter((p) => p === "acct").length === 2
  );
  const about = () => calls.flatMap(
    ({ people, subnets: subnets2 }) => [...people].flatMap((h) => {
      const who = hexToU8a4(h);
      return [
        ...ofOne.map((e) => e.key(who)),
        ...[...subnets2].flatMap(
          (n) => ofPair.map((e) => e.parts[0] === "acct" ? e.key(who, u16le(n)) : e.key(u16le(n), who))
        )
      ];
    })
  );
  await store.loadKeys([...about(), ...births.map((b) => f.entry("System.BlockHash").key(u32le(b)))]);
  for (const { people } of calls)
    for (const h of [...people]) {
      const cold = store.kv.get(f.entry("Owner").key(hexToU8a4(h)));
      if (cold) people.add(cold);
    }
  const stakes = calls.filter(({ people }) => people.size <= FEW).flatMap(
    ({ people, subnets: subnets2 }) => [...people].flatMap(
      (a) => [...people].flatMap(
        (b) => [...subnets2].flatMap(
          (n) => ofStake.map((e) => {
            const two = [a, b];
            return e.key(...e.parts.map((p) => p === "net" ? u16le(n) : hexToU8a4(two.shift())));
          })
        )
      )
    )
  );
  await store.loadKeys([...about(), ...stakes]);
  const slots = new Set(calls.flatMap(({ subnets: subnets2 }) => [...subnets2]).filter((n) => n > 0));
  await Promise.all([...slots].map((n) => store.loadPrefix(f.entry("Keys").under(u16le(n)))));
}
async function loadForCall(f, netuid) {
  const { store } = f;
  const bySubnet = (e) => e.parts.length === 1 && ["net", "mech", "u16"].includes(e.parts[0]) && e.pallet !== "Commitments";
  const all = [...f.entries.values()].filter(
    (e) => !/^(System\.(Events|ExtrinsicData)|Substrate)/.test(e.full)
  );
  await Promise.all([
    store.loadKeys([
      ...UNLISTED,
      ...all.filter((e) => !e.parts.length).map((e) => e.key()),
      ...all.filter(bySubnet).map((e) => e.key(u16le(netuid)))
    ]),
    store.loadPrefix(f.entry("NetworksAdded").prefix)
  ]);
  const subnets2 = store.under(f.entry("NetworksAdded").prefix).map((k) => hexToU8a4(`0x${k.slice(-4)}`));
  const together = slotsTogether(f);
  store.onMiss = async (key2) => {
    const e = f.byPrefix.get(key2.slice(0, MAP_LENGTH));
    if (e && bySubnet(e)) await store.loadKeys(subnets2.map((n) => e.key(n)));
    await together(key2);
  };
}

// core/src/names.ts
var ABSENT_UP_TO = {
  PendingGammaEmission: 486,
  SubnetGammaEmission: 486,
  SubnetEmissionWeights: 478,
  SubnetEpochConsensus: 473
};
var MINER_PAY_EVENT = "IncentiveAlphaEmittedToMiners";
var hasEvent = (registry, name) => registry.metadata.pallets.some(
  (p) => p.name.toString() === "SubtensorModule" && p.events.isSome && registry.lookup.getSiType(p.events.unwrap().type).def.asVariant.variants.some((v) => v.name.toString() === name)
);
function checkNames(f, names, { event = true } = {}) {
  const absent = [];
  const gone = [];
  for (const name of new Set(names)) {
    if (f.entries.has(`SubtensorModule.${name}`)) continue;
    if (f.spec <= (ABSENT_UP_TO[name] ?? 0)) absent.push(name);
    else gone.push(name);
  }
  if (event && !hasEvent(f.registry, MINER_PAY_EVENT)) gone.push(`event ${MINER_PAY_EVENT}`);
  if (gone.length) {
    throw new Integrity(
      `runtime ${f.spec} changed what we read: it has no ${gone.join(", ")}. This version of dryfork cannot read its epochs`
    );
  }
  return absent.sort();
}

// core/src/pay.ts
import { hexToU8a as hexToU8a5 } from "@polkadot/util";
var PER_U16 = 65535n;
function takeOf(net, rate) {
  if (net === 0n || rate === 0n) return 0n;
  if (rate >= PER_U16) return 0n;
  let total = net * PER_U16 / (PER_U16 - rate);
  while (total - total * rate / PER_U16 < net) total++;
  while (total > net && total - 1n - (total - 1n) * rate / PER_U16 >= net) total--;
  return total - net;
}
var sum = (list2) => list2.reduce((a, b) => a + b, 0n);
var minerPart = (s) => sum(s.miner);
var paidTo = (s) => (s.ownersSlot ? 0n : minerPart(s)) + s.own + s.root + s.take;
async function readPay(f, netuid, before, after) {
  const sub = u16le(netuid);
  const count = toNumber(await stored2(after, f.entry("SubnetworkN").key(sub)));
  const mechanisms = toNumber(await effective(f, before, "MechanismCountCurrent", sub)) || 1;
  const hotkeys = await Promise.all(
    Array.from({ length: count }, (_, uid) => stored2(after, f.entry("Keys").key(sub, u16le(uid))))
  );
  const owner = await stored2(after, f.entry("SubnetOwner").key(sub));
  const ownerHotkey = await stored2(after, f.entry("SubnetOwnerHotkey").key(sub));
  const slots = await Promise.all(
    hotkeys.map(async (h, uid) => {
      const hotkey = h ?? "0x";
      const cold = h && await stored2(after, f.entry("Owner").key(hexToU8a5(h)));
      return {
        uid,
        hotkey,
        miner: Array.from({ length: mechanisms }, () => 0n),
        own: 0n,
        root: 0n,
        take: 0n,
        ownersSlot: h !== null && (h === ownerHotkey || owner !== null && cold === owner)
      };
    })
  );
  const events = await stored2(after, f.entry("System.Events").key());
  for (const { event } of f.registry.createType("Vec<EventRecord>", hexToU8a5(events ?? "0x00"))) {
    if (event.section !== "subtensorModule" || event.method !== "IncentiveAlphaEmittedToMiners") continue;
    const index = Number(event.data[0]);
    if (index % MECHANISM_STEP !== netuid) continue;
    const mechanism = Math.floor(index / MECHANISM_STEP);
    event.data[1].forEach((v, uid) => {
      const slot = slots[uid];
      if (slot) slot.miner[mechanism] = (slot.miner[mechanism] ?? 0n) + BigInt(v.toString());
    });
  }
  const bySlot = new Map(slots.map((s) => [s.hotkey, s]));
  let outside = 0n;
  for (const [name, part] of [
    ["AlphaDividendsPerSubnet", "own"],
    ["RootAlphaDividendsPerSubnet", "root"]
  ]) {
    const prefix = f.entry(name).under(sub);
    let cursor = prefix;
    for (; ; ) {
      const page = await after.getKeysPaged(prefix, 256, cursor);
      for (const key2 of page) {
        const hotkey = `0x${key2.slice(-64)}`;
        const net = toBig(await stored2(after, key2));
        if (net === 0n) continue;
        const rate = toBig(await effective(f, before, "Delegates", hexToU8a5(hotkey)));
        const take = takeOf(net, rate);
        const slot = bySlot.get(hotkey);
        if (slot) {
          slot[part] += net;
          slot.take += take;
        } else outside += net + take;
      }
      if (page.length < 256) break;
      cursor = page.at(-1);
    }
  }
  return {
    slots,
    miners: sum(slots.filter((s) => !s.ownersSlot).map(minerPart)),
    withheld: sum(slots.filter((s) => s.ownersSlot).map(minerPart)),
    own: sum(slots.map((s) => s.own)),
    root: sum(slots.map((s) => s.root)),
    take: sum(slots.map((s) => s.take)),
    outside
  };
}
var validatorsTotal = (p) => p.own + p.root + p.take + p.outside;
var alpha = (rao) => Number(rao) / 1e9;
var totalPaid = (p) => alpha(p.miners + p.withheld + validatorsTotal(p));
async function epochMode(f, layer, netuid) {
  if (!f.has("SubnetEpochConsensus")) return "yuma";
  return toNumber(await effective(f, layer, "SubnetEpochConsensus", u16le(netuid))) === 1 ? "null" : "yuma";
}
async function sumsOff(f, netuid, before, after, pay) {
  if (!f.has("SubnetEmissionWeights")) return null;
  const pots = await readPots(f, before, netuid);
  const { split } = await readSplit(f, before, netuid);
  const out = toBig(await stored2(after, f.entry("SubnetAlphaOutEmission").key(u16le(netuid))));
  const miners = pots.miner + out * split.miner / ONE;
  const validators = pots.validator + pots.root + out * split.validator / ONE;
  return {
    miners: alpha(pay.miners + pay.withheld - miners),
    validators: alpha(validatorsTotal(pay) - validators)
  };
}

// core/src/offered.ts
var DEFAULT_SPLIT = "--split owner=18,validator=41,miner=rest";
var COMMON_SPLIT = "--split miner=33,validator=rest";
async function offeredChanges({ f, netuid }) {
  const sub = u16le(netuid);
  const { split, gamma } = await readSplit(f, f.layer, netuid);
  const usual = newSplit(split, 0n, { owner: 18, validator: 41, burn: 0, recycle: 0, miner: "rest" });
  const near = (a, b) => (a > b ? a - b : b - a) < ONE / 10000n;
  const onDefault = gamma === 0n && ["owner", "validator", "miner"].every((p) => near(split[p], usual[p]));
  const mechanisms = toNumber(await effective(f, f.layer, "MechanismCountCurrent", sub)) || 1;
  const yuma3 = await effective(f, f.layer, "Yuma3On", sub) === "0x01";
  const share = Math.floor(65535 / mechanisms);
  return [
    onDefault ? COMMON_SPLIT : DEFAULT_SPLIT,
    `--set epoch_consensus=${await epochMode(f, f.layer, netuid) === "null" ? "yuma" : "null"}`,
    "--set activity_cutoff_factor=1000",
    ...mechanisms > 1 ? [
      `--set mechanism_split=${Array.from({ length: mechanisms }, (_, i) => i ? share : 65535 - share * (mechanisms - 1)).join(",")}`
    ] : [],
    `--silence ${await largestValidator(f, f.layer, netuid)}`,
    `--set yuma3_enabled=${yuma3 ? "off" : "on"}`
  ];
}
async function otherChanges({ f, netuid }) {
  const liquid = await effective(f, f.layer, "LiquidAlphaOn", u16le(netuid)) === "0x01";
  const validator = await largestValidator(f, f.layer, netuid);
  const slots = toNumber(await effective(f, f.layer, "SubnetworkN", u16le(netuid)));
  const weights = { [slots - 1]: 1, [slots - 2]: 3 };
  return [
    `--set liquid_alpha_enabled=${liquid ? "off" : "on"}`,
    "--set liquid_alpha_consensus_mode=current",
    "--set alpha_values=45875,58982",
    "--set bonds_moving_avg=800000",
    "--set bonds_penalty=0",
    "--set kappa=40000",
    "--set max_validators=8",
    `--stake ${validator}=+100`,
    `--stake ${validator}=-1`,
    `--weights ${JSON.stringify([{ validator, mechanism: 0, weights }])}`
  ];
}

// core/src/results.ts
import { hexToU8a as hexToU8a6 } from "@polkadot/util";
var RESULT_SET = {
  slots: [
    "Incentive",
    "Dividends",
    "Emission",
    "Consensus",
    "ConsensusByMechanism",
    "ValidatorTrust",
    "ValidatorPermit",
    "Active",
    "StakeWeight",
    "LastUpdate"
  ],
  matrices: ["Weights", "Bonds"],
  payouts: ["AlphaDividendsPerSubnet", "RootAlphaDividendsPerSubnet"],
  clocks: [
    "LastEpochBlock",
    "SubnetEpochIndex",
    "BlocksSinceLastStep",
    "LastMechansimStepBlock",
    "MinerBurned",
    "PendingServerEmission",
    "PendingValidatorEmission",
    "PendingRootAlphaDivs",
    "PendingOwnerCut",
    "PendingGammaEmission"
  ]
};
var COMPARED = [
  ...Object.values(RESULT_SET).flat(),
  ...["TotalHotkeyAlpha", "SubnetOwnerHotkey", "SubnetworkN", "Keys", "MechanismCountCurrent"]
];
var READ_NAMES = [
  ...COMPARED,
  ...["SubnetOwner", "Owner", "Delegates", "Tempo", "SubnetAlphaOutEmission", "SubnetEmissionWeights"],
  ...["SubnetGammaEmission", "SubnetEpochConsensus", "ActivityCutoffFactorMilli", "PendingEpochAt"],
  ...["CommitRevealWeightsEnabled", "LastRateLimitedBlock", "AdminFreezeWindow", "TransactionKeyLastBlock"]
];
var MINER_PAY = "event IncentiveAlphaEmittedToMiners";
var Reader = class {
  guard;
  hash;
  #kv = /* @__PURE__ */ new Map();
  constructor(guard, hash) {
    this.guard = guard;
    this.hash = hash;
  }
  async load(keys) {
    const todo = [...new Set(keys)].filter((k) => !this.#kv.has(k));
    const parts = Array.from(
      { length: Math.ceil(todo.length / 1e3) },
      (_, i) => todo.slice(i * 1e3, (i + 1) * 1e3)
    );
    await Promise.all(
      parts.map(async (part) => {
        const r = await this.guard.send("state_queryStorageAt", [part, this.hash]);
        const got = new Map(r[0]?.changes ?? []);
        for (const k of part) this.#kv.set(k, answered(got, k));
      })
    );
  }
  get(key2) {
    const v = this.#kv.get(key2);
    if (v === void 0) throw new Error(`not loaded: ${key2}`);
    return v;
  }
  async keysUnder(prefix) {
    const out = [];
    for (; ; ) {
      const page = await this.guard.send("state_getKeysPaged", [
        prefix,
        1e3,
        out.at(-1) ?? prefix,
        this.hash
      ]);
      for (const k of page) out.push(k);
      if (page.length < 1e3) return out;
    }
  }
};
var minerPay = (f, raw, netuid) => [...f.registry.createType("Vec<EventRecord>", hexToU8a6(raw ?? "0x00"))].map((r) => r.event).filter((e) => e.section === "subtensorModule" && e.method === "IncentiveAlphaEmittedToMiners").filter((e) => mechanismIndexes(netuid, 16).includes(Number(e.data[0]))).map((e) => e.toHex());
async function compareEpoch(f, netuid, built, mainnetHash) {
  const after = new Reader(f.guard, mainnetHash);
  const before = f.store;
  const fork = (key2) => stored2(built.layer, key2);
  const sub = u16le(netuid);
  const single = async (name) => f.has(name) ? before.get(f.entry(name).key(sub)) : null;
  const mechanisms = toNumber(await single("MechanismCountCurrent")) || 1;
  const list2 = [];
  const absent = checkNames(f, COMPARED, { event: false });
  const hotkeys = /* @__PURE__ */ new Set();
  const each = (names, fn) => Promise.all(
    names.flatMap((name) => {
      if (!f.has(name)) return [];
      const indexes = f.entry(name).parts[0] === "mech" ? mechanismIndexes(netuid, mechanisms) : [netuid];
      return indexes.map((i) => fn(name, i));
    })
  );
  await each(
    RESULT_SET.slots,
    (name, i) => void list2.push({ name, key: f.entry(name).key(u16le(i)), clock: false })
  );
  await each(
    RESULT_SET.clocks,
    (name, i) => void list2.push({ name, key: f.entry(name).key(u16le(i)), clock: true })
  );
  await each([...RESULT_SET.matrices, ...RESULT_SET.payouts], async (name, i) => {
    const prefix = f.entry(name).under(u16le(i));
    const keys = new Set(await after.keysUnder(prefix));
    const map = prefix.slice(0, MAP_LENGTH);
    for (let k = await built.layer.findNextKey(map, prefix); k?.startsWith(prefix); k = await built.layer.findNextKey(map, k)) {
      keys.add(k);
    }
    for (const key2 of keys) {
      list2.push({ name, key: key2, clock: false });
      if (name.endsWith("DividendsPerSubnet")) hotkeys.add(`0x${key2.slice(-64)}`);
    }
  });
  const owner = await single("SubnetOwnerHotkey");
  if (owner) hotkeys.add(owner);
  for (let uid = 0; uid < toNumber(await single("SubnetworkN")); uid++) {
    const h = await fork(f.entry("Keys").key(sub, u16le(uid)));
    if (h) hotkeys.add(h);
  }
  for (const h of hotkeys) {
    list2.push({
      name: "TotalHotkeyAlpha",
      key: f.entry("TotalHotkeyAlpha").key(hexToU8a6(h), sub),
      clock: false
    });
  }
  const events = f.entry("System.Events").key();
  const wrote = writtenKeys(built);
  const sinceEpoch = f.entry("BlocksSinceLastStep").key(sub);
  await after.load([...list2.map((x) => x.key), ...wrote, events, sinceEpoch]);
  await before.loadKeys(list2.map((x) => x.key));
  const out = {
    netuid,
    block: built.number,
    entries: 0,
    equal: 0,
    moved: 0,
    movedEqual: 0,
    differences: [],
    absent,
    epochRan: toNumber(after.get(sinceEpoch)) === 0,
    wholeBlock: { keys: 0, equal: 0, differing: {} }
  };
  const count = (same, moved, difference) => {
    out.entries++;
    if (same) out.equal++;
    else out.differences.push(difference);
    if (moved) out.moved++;
    if (moved && same) out.movedEqual++;
  };
  for (const { name, key: key2, clock } of list2) {
    const ours2 = await fork(key2);
    const theirs2 = after.get(key2);
    count(ours2 === theirs2, !clock && theirs2 !== await before.get(key2), {
      name,
      key: key2,
      fork: ours2,
      mainnet: theirs2
    });
  }
  const ours = minerPay(f, await fork(events), netuid).join();
  const theirs = minerPay(f, after.get(events), netuid).join();
  count(ours === theirs, theirs !== "", { name: MINER_PAY, key: events, fork: ours, mainnet: theirs });
  out.wholeBlock = await compareWritten(f, built, after);
  return out;
}
async function compareWritten(f, built, after) {
  const wrote = writtenKeys(built);
  await after.load(wrote);
  const out = { keys: wrote.length, equal: 0, differing: {} };
  for (const key2 of wrote) {
    if (await stored2(built.layer, key2) === after.get(key2)) {
      out.equal++;
      continue;
    }
    const name = f.byPrefix.get(key2.slice(0, MAP_LENGTH))?.full ?? key2;
    out.differing[name] = (out.differing[name] ?? 0) + 1;
  }
  return out;
}
var writtenKeys = (built) => [...built.diff.keys()].filter((k) => k !== RUNTIME_CODE);
var compareBlock = (f, built, mainnetHash) => compareWritten(f, built, new Reader(f.guard, mainnetHash));

// core/src/prove.ts
async function openEpoch({ netuid, block, guard, cache }, onStep) {
  const f = await openFork({ block: block - 1, guard, ...cache && { cache } });
  const absent = checkNames(f, READ_NAMES);
  onStep?.(`forked mainnet at block ${block - 1}, runtime ${f.spec}`);
  const { real, due } = await keeping(f, cache, onStep, async () => ({
    real: await mainnetBlock(guard, block),
    due: (await loadNextBlock(f)).due
  }));
  if (!due.includes(netuid)) throw new NoEpoch(`subnet ${netuid} had no epoch in block ${block}`);
  onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`);
  return { f, real, netuid, absent };
}
async function keeping(f, cache, onStep, work) {
  try {
    return await work();
  } catch (e) {
    await cache?.save(f.store).catch(() => {
    });
    if (cache) onStep?.(`stopped; ${f.store.kv.size} values are kept for the next try`);
    throw e;
  }
}
async function checkControl(e, start, built, onStep, { replay = true } = {}) {
  const { f, real, netuid } = e;
  const alone = await compareEpoch(f, netuid, built, real.hash);
  let comparison = alone;
  if (!comparison.epochRan) throw new NoEpoch(`subnet ${netuid} had no epoch in block ${real.number}`);
  const without = comparison.differences.length;
  let transactions = null;
  if (without && replay) {
    onStep?.(`${without} values differ from mainnet; building the block again with its own transactions`);
    const parent = { number: f.block, hash: f.hash, layer: start };
    const own = real.extrinsics.slice(1);
    await loadForTransactions(f, own).catch((e2) => {
      if (!(e2 instanceof OfflineRead)) throw e2;
    });
    const again = await buildBlock(f, parent, { like: real, transactions: own });
    comparison = await compareEpoch(f, netuid, again, real.hash);
    transactions = {
      inBlock: again.outcomes.length,
      applied: again.outcomes.filter(applied).length,
      notApplied: again.outcomes.flatMap((outcome, i) => {
        if (applied(outcome)) return [];
        const { method } = f.registry.createType("Extrinsic", real.extrinsics[i + 1]);
        return [`${method.section}.${method.method}: ${outcome}`];
      }),
      differWithout: without
    };
  }
  return {
    comparison,
    alone,
    checked: true,
    entries: comparison.entries,
    equal: comparison.equal,
    moved: comparison.moved,
    movedEqual: comparison.movedEqual,
    transactions,
    misses: comparison.differences.map((d) => ({ name: d.name, key: d.key })),
    outsideResultSet: comparison.wholeBlock.differing
  };
}
var NoEpoch = class extends Error {
  name = "NoEpoch";
};
async function proveEpoch(o) {
  const started = Date.now();
  const { netuid, block, guard = new Guard(), cache, onStep } = o;
  const e = await openEpoch({ netuid, block, guard, cache }, onStep);
  const { f } = e;
  const loadSeconds = (Date.now() - started) / 1e3;
  const { built, control } = await keeping(f, cache, onStep, async () => {
    const built2 = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: e.real });
    onStep?.(`built block ${block}: ${built2.diff.size} values written`);
    return { built: built2, control: await checkControl(e, f.layer, built2, onStep) };
  });
  const pay = await readPay(f, netuid, f.layer, built.layer);
  const paySumOff = await sumsOff(f, netuid, f.layer, built.layer, pay);
  await cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  const { transactions, comparison } = control;
  const equal = comparison.differences.length === 0;
  return {
    ...comparison,
    mainnetHash: e.real.hash,
    forkedAt: f.block,
    spec: f.spec,
    epochMode: await epochMode(f, f.layer, netuid),
    verdict: equal ? transactions ? "equal with the block's transactions" : "equal" : "different",
    ...transactions && { transactions },
    alphaPaid: totalPaid(pay),
    paySumOff,
    loadSeconds,
    requests: guard.requests,
    throttled: guard.throttled,
    seconds: (Date.now() - started) / 1e3
  };
}

// core/src/real-cases.json
var real_cases_default = {
  activity_cutoff_factor: {
    cases: 2,
    equal: 2
  },
  "epoch_consensus=null": {
    cases: 11,
    equal: 11
  },
  "epoch_consensus=yuma": {
    cases: 2,
    equal: 2
  },
  liquid_alpha_enabled: {
    cases: 1,
    equal: 1
  },
  split: {
    cases: 54,
    equal: 54,
    worstPercent: 1146703816879309e-21
  },
  yuma3_enabled: {
    cases: 1,
    equal: 1
  }
};

// core/src/real-cases.ts
var COUNTS = real_cases_default;
var none = (what) => ({
  source: "none",
  text: `No real case of this kind was checked: ${what}.`,
  cases: 0,
  equal: 0
});
function realCases(change) {
  if (change.kind === "silence") return none("a validator that goes quiet leaves no record of a decision");
  if (change.kind === "stake") return none("stake moves all the time, so no single move was repeated");
  if (change.kind === "weights") return none("these are your weights, not a validator's real ones");
  if (change.kind === "split") {
    const c2 = COUNTS.split;
    if (!c2?.cases) return none("no recorded split change was repeated yet");
    return {
      source: "C20",
      text: `In ${c2.equal} of ${c2.cases} real split changes, mainnet's next full pots for miners, for the owner, and for validators with root were within 1% of what this rule gives (largest difference ${(c2.worstPercent ?? 0).toFixed(3)}%). That is arithmetic on mainnet's own numbers, not a fork run.`,
      cases: c2.cases,
      equal: c2.equal
    };
  }
  const { name } = change.setting;
  const id = name === "epoch_consensus" ? `${name}=${change.value === "Null" ? "null" : "yuma"}` : name;
  const c = COUNTS[id];
  if (!c?.cases) return none(`no owner's change of ${id} that made a difference was repeated`);
  return {
    source: "C",
    text: `${c.equal} of ${c.cases} real owner changes of ${id} came out equal to mainnet when repeated.`,
    ...c
  };
}

// core/src/whatif.ts
import { hexToU8a as hexToU8a7 } from "@polkadot/util";

// core/src/report-types.ts
var MOVED_PERCENT = 1;
var MOVED_ALPHA = 1e-3;
var movedFloor = (r) => r.tempo && r.pot.blocks < r.pot.of ? MOVED_ALPHA * r.pot.blocks / r.pot.of : MOVED_ALPHA;
var DUST = 1e-6;

// core/src/report.ts
function describeProof(p) {
  const lines = [
    `Subnet ${p.netuid}, block ${p.block}: ${p.verdict}`,
    `  compared     ${p.equal} of ${p.entries} values are the same bytes as on mainnet`,
    `  moved        ${p.movedEqual} of ${p.moved} values this epoch changed are the same bytes`,
    `  whole block  ${p.wholeBlock.equal} of ${p.wholeBlock.keys} values the fork wrote`
  ];
  if (p.transactions) {
    const t = p.transactions;
    lines.push(
      `  transactions ${t.applied} of ${t.inBlock} applied; without them ${t.differWithout} values differed`
    );
    for (const n of t.notApplied) lines.push(`    not applied: ${n}`);
  }
  for (const d of p.differences) lines.push(`    differs: ${d.name} ${d.key}`);
  if (p.absent.length) lines.push(`  not in runtime ${p.spec}: ${p.absent.join(", ")}`);
  lines.push(`  mainnet      ${p.mainnetHash}`);
  lines.push(
    `  took         ${p.seconds.toFixed(1)} s, ${p.requests} read requests, ${p.throttled} throttled`
  );
  return lines.join("\n");
}
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
var amount = (n) => n > 0 && n < 1e-4 ? "<0.0001" : n >= 100 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toFixed(4);
var percentText = (s) => s.pct === null ? s.after > 0 ? "new" : "0%" : s.pct >= 1e3 ? `x${(1 + s.pct / 100).toFixed(1)}` : `${s.pct > 0 ? "+" : ""}${s.pct.toFixed(1)}%`;
var byAlpha = (a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before);
var losers = (r) => r.slots.filter((s) => s.moved && s.after < s.before).sort(byAlpha);
var winners = (r) => r.slots.filter((s) => s.moved && s.after > s.before).sort(byAlpha);
var slightly = (r, way) => r.slots.filter(
  (s) => !s.moved && Math.max(s.before, s.after) >= movedFloor(r) && (way === "down" ? s.before - s.after : s.after - s.before) > DUST
);
var overLimit = (r, limit) => [...losers(r), ...slightly(r, "down")].filter((s) => s.pct !== null && s.pct < -limit);
var potsMoved = (r) => {
  if (!r.fill) return [];
  const { control, changed } = r.fill;
  return Object.keys(control).filter((p) => {
    const most = Math.max(control[p], changed[p]);
    return most > 0 && Math.abs(control[p] - changed[p]) / most >= 1e-4;
  });
};
var refusedNow = (r) => r.send?.status === "refused" ? ' But mainnet would refuse this call today: see "sending it".' : "";
var whatToDo = (r) => {
  if (r.kind === "upgrade") return "Tell them before the next release.";
  if (r.change.sender === "root")
    return "Only root can make this change: take these numbers to whoever decides it.";
  if (r.change.sender === null) return "Talk to them before anybody does this.";
  return refusedNow(r).trim() || "Tell them before you send this.";
};
function nextStep(r) {
  const report = r;
  if (r.control.misses.length)
    return `Do not act on this report: ${r.tempo ? "the epoch it starts after" : "its unchanged side"} does not equal mainnet. Run "dryfork prove" on this epoch to see which values differ.`;
  if (r.change.inForce) return "This is already in force: sending it changes nothing.";
  const lost = losers(report);
  const heavy = overLimit(report, 10);
  const little = slightly(report, "down");
  const act = whatToDo(report);
  if (heavy.length) return `${plural(heavy.length, "slot")} would lose more than 10%. ${act}`;
  if (lost.length) return `${plural(lost.length, "slot")} would lose, none more than 10%. ${act}`;
  if (little.length)
    return `${plural(little.length, "slot")} would lose, each less than ${MOVED_PERCENT}%. ${act}`;
  if (winners(report).length || slightly(report, "up").length)
    return `No slot would lose pay in this epoch.${refusedNow(report)}`;
  if (r.kind === "upgrade")
    return potsMoved(r).length ? `No slot moved in this epoch, but the new runtime fills the pots differently (${potsMoved(r).join(", ")}): the next epochs will pay other amounts.` : "No change: no slot moved, and the pots fill as before.";
  return r.change.moves === "validators only" ? "No slot moved in this epoch. This setting can only move validators, and may need more epochs to do so." : `No slot moved in this epoch. To see one that does, try: dryfork what-if --netuid ${r.netuid} --split miner=33,validator=rest`;
}
function controlText(c) {
  const t = c.transactions;
  const counts = `${c.equal} of ${c.entries} values, ${c.movedEqual} of the ${c.moved} this epoch changed`;
  if (c.misses.length) return `DIFFERS from mainnet: only ${counts} are equal`;
  if (!t) return `equal to mainnet: ${counts}`;
  return `equal to mainnet only with that block's own ${plural(t.inBlock, "transaction")} (${t.applied} applied): ${counts}. ${plural(t.differWithout, "value")} differ without them. Gain and loss are built without them`;
}
var shown = (before, after) => {
  const [a, b] = [before ?? "", after ?? ""];
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  const from = same > 32 ? same - 8 & ~1 : 0;
  const cut = (v) => v === null ? "nothing" : `${from ? `(${from / 2 - 1} bytes)...` : ""}${v.slice(from, from + 40)}${v.length > from + 40 ? "..." : ""}`;
  return `${cut(before)} -> ${cut(after)}`;
};
function describeReport(r, { max = 12 } = {}) {
  const out = [];
  const line = (label, text2) => out.push(`  ${label.padEnd(12)} ${text2}`);
  const down = losers(r);
  const up = winners(r);
  out.push(`Subnet ${r.netuid}${r.subnetName && ` (${r.subnetName})`}: ${r.change.text}`);
  out.push(r.notForecast, "");
  const { totals: t, pot } = r;
  const partly = r.tempo !== void 0 && pot.blocks < pot.of;
  const whole2 = t.miners.before + t.withheld.before + t.validators.before + t.owner.before;
  const share = (n) => `${(100 * n / (whole2 || 1)).toFixed(2)}%`;
  const pay = partly ? share : amount;
  const unit = partly ? "of the pay" : "alpha";
  const pays = (w) => `${pay(w.before)} -> ${pay(w.after)}`;
  const slots = (title, list2) => {
    out.push(`${title} (${list2.length})`);
    for (const s of list2.slice(0, max))
      out.push(
        `  slot ${String(s.uid).padStart(4)}  ${s.role.join("+").padEnd(15)} ${pay(s.before).padStart(9)} -> ${pay(s.after).padStart(9)} ${unit}  ${percentText(s).padStart(8)}`
      );
    if (list2.length > max) out.push(`  and ${list2.length - max} more: use --json for all of them`);
    if (!list2.length) out.push("  nobody");
    out.push("");
  };
  slots("Lose", down);
  slots("Gain", up);
  const [less, more] = [slightly(r, "down").length, slightly(r, "up").length];
  if (less || more)
    out.push(
      `Not listed, because it is less than ${MOVED_PERCENT}%: ${plural(less, "slot")} lose and ${more} gain.`
    );
  out.push(
    `A slot is listed when its pay changes by ${MOVED_PERCENT}% or more and is at least ${partly ? `${Number(movedFloor(r).toPrecision(2))} alpha, as much of 0.001 as this pot is of a full one` : "0.001 alpha"}. Pay is what the chain assigned to the slot.`,
    ""
  );
  line("miners", `${pays(t.miners)} ${unit}`);
  if (t.withheld.before || t.withheld.after)
    line("held back", `${pays(t.withheld)} ${unit}, aimed at the owner's own slots`);
  line(
    "validators",
    `${pays(t.validators)} ${unit}, of which ${pays(t.outside)} to hotkeys without a slot here`
  );
  line("owner's cut", `${pays(t.owner)} ${unit}`);
  if (t.neverPaidPercent && t.neverPaidPercent >= 0.01)
    line("never paid", `${t.neverPaidPercent.toFixed(2)}% of the output reached no pot`);
  out.push("");
  const how = r.epochMode.control === r.epochMode.changed ? r.epochMode.control : `${r.epochMode.control} -> ${r.epochMode.changed}`;
  if (r.tempo) {
    line(
      "mode",
      `tempo: ${plural(pot.blocks, "block")} built after the epoch in block ${r.tempo.startedAfter}, with nobody's transactions, then the next epoch${r.tempo.early ? " before its time" : ""} (${how})`
    );
    line(
      "pot",
      `${pot.blocks} of ${pot.of} blocks${partly ? ". Compare shares, not amounts: 100% is what the unchanged side paid" : ""}`
    );
    const quiet = (s) => s.validators ? `${plural(s.validators, "validator")}, ${s.stakePercent.toFixed(2)}% of the stake` : "nobody";
    line(
      "gone quiet",
      `nobody sends new weights on a fork. Stopped counting since that epoch: without the change ${quiet(r.tempo.silent.control)}; with it ${quiet(r.tempo.silent.changed)}`
    );
  } else {
    line("mode", `rewind: this epoch, run again (${how})`);
    line(
      "pot",
      `mainnet's own ${pot.blocks} blocks${pot.blocks < pot.of ? `, fewer than a tempo of ${pot.of}` : ""}${pot.dividedAgain ? ", divided again by the new split" : ""}`
    );
  }
  if (pot.split)
    line(
      "split",
      Object.entries(pot.split).filter(([, w]) => w.before || w.after).map(([p, w]) => `${p} ${w.before.toFixed(1)}% -> ${w.after.toFixed(1)}%`).join(", ")
    );
  if (r.fill) {
    const { control, changed } = r.fill;
    const text2 = Object.keys(control).filter((p) => control[p] || changed[p]).map((p) => `${p} ${amount(control[p])} -> ${amount(changed[p])}`).join(", ");
    line("one block", `adds to the pots, in alpha: ${text2}`);
  }
  if (r.upgradedTo) line("migrations", r.upgradedTo.migrations);
  line(
    "runtime",
    `${r.runtime.spec}${r.upgradedTo ? ` -> ${r.upgradedTo.spec}` : ""}, sha256 ${(r.upgradedTo ?? r.runtime).sha256}`
  );
  if (r.tempo) {
    line("unchanged", "no mainnet check in this mode");
    line("last epoch", `block ${r.tempo.startedAfter}, run again: ${controlText(r.control)}`);
  } else line("unchanged", controlText(r.control));
  line("changed", r.change.realCase.text);
  line("edits we made", r.edits.length ? "" : "none");
  for (const e of r.edits) out.push(`    [${e.branch}] ${e.label}: ${e.name} ${shown(e.before, e.after)}`);
  if (r.send) line("sending it", r.send.text);
  else if (r.change.sender === "root") line("sending it", "an owner cannot send this: only root can");
  line("took", `${r.timing.seconds.toFixed(1)} s, ${plural(r.timing.requests, "read request")}`);
  out.push("", `Next: ${r.next}`);
  return out.join("\n");
}

// core/src/send.ts
import { u8aToHex as u8aToHex6 } from "@polkadot/util";
var MECHANISM_WAIT = 7200;
var FAR = 1e5;
async function sendableFrom(guard, sibling, netuid, change, at) {
  if (change.kind !== "split" && change.kind !== "setting") return null;
  if (change.kind === "setting" && change.setting.sender === "root") return null;
  const head = at ?? (await finalizedHead(guard)).number;
  const f = await openFork({ block: head, guard, sibling });
  if (change.kind === "setting" && change.setting.name === "epoch_consensus")
    await loadNextBlock(f, { netuids: [netuid] });
  else await loadForCall(f, netuid);
  const from = await ownerOf(f, f.layer, netuid);
  let owner;
  if (change.kind === "setting") owner = await settingCall(f, f.layer, netuid, change.setting, change.value);
  else {
    const { split, gamma } = await readSplit(f, f.layer, netuid);
    owner = await splitCall(f, f.layer, netuid, newSplit(split, gamma, change.parts));
  }
  return tryBlocks(f, netuid, head, { ...owner, from });
}
var epochBefore = (s, b) => b < s.lastEpoch ? s.lastEpoch : s.lastEpoch + Math.floor((b - s.lastEpoch) / s.tempo) * s.tempo;
var frozen = (s, b) => s.tempo > 0 && epochBefore(s, b) + s.tempo - b < s.freeze;
var firstOpen = (s, b) => {
  for (let i = b; i < b + 2 * s.tempo + 1; i++) if (!frozen(s, i)) return i;
  return null;
};
async function tryBlocks(f, netuid, head, owner) {
  const sub = u16le(netuid);
  const num = async (name, ...parts) => toNumber(await effective(f, f.layer, name, ...parts));
  const schedule = {
    tempo: await num("Tempo", sub),
    lastEpoch: await num("LastEpochBlock", sub),
    freeze: await num("AdminFreezeWindow")
  };
  const wait = owner.wait === "split" ? await num("SubnetEmissionWeightsRateLimit") : owner.wait === "mechanisms" ? MECHANISM_WAIT : schedule.tempo * await num("OwnerHyperparamRateLimit");
  const last = Number(toBig(await stored2(f.layer, owner.timer)));
  const unconfirmed = {
    source: "node",
    status: "unconfirmed",
    head,
    fromBlock: null,
    wait: null,
    text: "We could not confirm when mainnet would accept this call."
  };
  const first = firstOpen(schedule, Math.max(head + 1, last ? last + wait : 0));
  const second = first === null ? null : firstOpen(schedule, first + wait);
  if (first === null || second === null || first - head > FAR) return unconfirmed;
  const at = (b, more = []) => f.layer.fork([
    [f.entry("LastEpochBlock").key(sub), u8aToHex6(u64le(epochBefore(schedule, b)))],
    [f.entry("BlocksSinceLastStep").key(sub), u8aToHex6(u64le(b - epochBefore(schedule, b)))],
    [f.entry("PendingEpochAt").key(sub), null],
    [f.entry("System.Number").key(), u8aToHex6(u32le(b))],
    ...more
  ]);
  const answer = async (b, more) => (await applyCall(f, at(b, more), { from: owner.from, call: owner.call })).error;
  const sent = [[owner.timer, u8aToHex6(u64le(first))]];
  const accepted = await answer(first);
  if (accepted !== null) {
    return {
      source: "node",
      status: "refused",
      head,
      fromBlock: null,
      wait: null,
      text: `Mainnet would refuse this call in block ${first}: ${accepted}.`
    };
  }
  const early = first > head + 1 ? await answer(first - 1) : "not asked";
  const tooSoon = await answer(second - 1, sent);
  const again = await answer(second, sent);
  if (early === null || tooSoon === null || again !== null) return unconfirmed;
  const now = first === head + 1;
  const start = now ? `You can send this now (read at block ${head}).` : `You can send this from block ${first}, in ${first - head} blocks (read at block ${head}).`;
  return {
    source: "node",
    status: now ? "now" : "later",
    head,
    fromBlock: first,
    wait: second - first,
    text: `${start} It is one try: after that, not again for ${second - first} blocks, if epochs keep their schedule.`
  };
}

// core/src/whatif.ts
var SLOT_LISTS = [
  "Incentive",
  "Consensus",
  "ConsensusByMechanism",
  "Dividends",
  "ValidatorTrust",
  "StakeWeight"
];
var SLOT_FLAGS = ["ValidatorPermit", "Active"];
var lower = (name) => name[0].toLowerCase() + name.slice(1);
async function slotValues(f, netuid, after, mechanisms) {
  const perSubnet = {};
  const perMechanism = Array.from({ length: mechanisms }, () => ({}));
  for (const name of SLOT_LISTS) {
    if (!f.has(name)) continue;
    const e = f.entry(name);
    if (e.parts[0] !== "mech") perSubnet[lower(name)] = u16List(await stored2(after, e.key(u16le(netuid))));
    else
      for (const [m, i] of mechanismIndexes(netuid, mechanisms).entries())
        perMechanism[m][lower(name)] = u16List(await stored2(after, e.key(u16le(i))));
  }
  for (const name of SLOT_FLAGS)
    if (f.has(name)) perSubnet[lower(name)] = boolList(await stored2(after, f.entry(name).key(u16le(netuid))));
  return { perSubnet, perMechanism };
}
async function runEpoch(e, f, start) {
  const { netuid, real } = e;
  const built = await buildBlock(f, { number: f.block, hash: f.hash, layer: start }, { like: real });
  return {
    f,
    start,
    built,
    pay: await readPay(f, netuid, start, built.layer),
    mode: await epochMode(f, start, netuid),
    mechanisms: toNumber(await effective(f, start, "MechanismCountCurrent", u16le(netuid))) || 1
  };
}
var both = (a, b, uid) => Object.fromEntries(
  [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].map((name) => [
    name,
    { before: a[name]?.[uid] ?? null, after: b[name]?.[uid] ?? null }
  ])
);
var percent = (before, after) => before === 0n ? null : Number((after - before) * 100000000n / before) / 1e6;
async function slotReports(netuid, a, b, floor = MOVED_ALPHA) {
  const mechanisms = Math.max(a.mechanisms, b.mechanisms);
  const va = await slotValues(a.f, netuid, a.built.layer, mechanisms);
  const vb = await slotValues(b.f, netuid, b.built.layer, mechanisms);
  const out = [];
  const none2 = (uid, hotkey) => ({
    uid,
    hotkey,
    miner: [],
    own: 0n,
    root: 0n,
    take: 0n,
    ownersSlot: false
  });
  for (let uid = 0; uid < Math.max(a.pay.slots.length, b.pay.slots.length); uid++) {
    const x = a.pay.slots[uid] ?? none2(uid, b.pay.slots[uid].hotkey);
    const y = b.pay.slots[uid] ?? none2(uid, x.hotkey);
    const [before, after] = [paidTo(x), paidTo(y)];
    const values = both(va.perSubnet, vb.perSubnet, uid);
    const mech = Array.from({ length: mechanisms }, (_, id) => ({
      id,
      before: x.ownersSlot ? 0 : alpha(x.miner[id] ?? 0n),
      after: y.ownersSlot ? 0 : alpha(y.miner[id] ?? 0n),
      values: both(va.perMechanism[id], vb.perMechanism[id], uid)
    }));
    const changed = [values, ...mech.map((m) => m.values)].some(
      (v) => Object.values(v).some((x2) => x2.before !== x2.after)
    );
    const held = [minerPart(x), minerPart(y)];
    if (!before && !after && !held[0] && !held[1] && !changed) continue;
    const pct = percent(before, after);
    const large = Math.max(alpha(before), alpha(after)) >= floor;
    const validator = x.own + x.root + x.take + y.own + y.root + y.take > 0n;
    const miner = minerPart(x) + minerPart(y) > 0n;
    out.push({
      uid,
      hotkey: x.hotkey,
      role: [
        ...x.ownersSlot || y.ownersSlot ? ["owner"] : [],
        ...validator ? ["validator"] : [],
        ...miner ? ["miner"] : []
      ],
      before: alpha(before),
      after: alpha(after),
      pct,
      moved: large && before !== after && (pct === null || Math.abs(pct) >= MOVED_PERCENT),
      withheld: x.ownersSlot || y.ownersSlot ? { before: x.ownersSlot ? alpha(held[0]) : 0, after: y.ownersSlot ? alpha(held[1]) : 0 } : null,
      parts: {
        miner: { before: x.ownersSlot ? 0 : alpha(held[0]), after: y.ownersSlot ? 0 : alpha(held[1]) },
        own: { before: alpha(x.own), after: alpha(y.own) },
        root: { before: alpha(x.root), after: alpha(y.root) },
        take: { before: alpha(x.take), after: alpha(y.take) }
      },
      values,
      mech
    });
  }
  return out;
}
var potsAlpha = (p) => ({
  miner: alpha(p.miner),
  validator: alpha(p.validator),
  root: alpha(p.root),
  owner: alpha(p.owner),
  gamma: alpha(p.gamma)
});
async function fillOfNextBlock(f, side, netuid, more = []) {
  const layer = side.layer.fork(more);
  const next = await buildBlock(f, { number: side.number, hash: f.hash, layer });
  const [was, is] = [await readPots(f, layer, netuid), await readPots(f, next.layer, netuid)];
  return Object.fromEntries(
    Object.entries(is).map(([k, v]) => [k, v - was[k]])
  );
}
async function subnetName(f, netuid) {
  if (!f.has("SubnetIdentitiesV3")) return "";
  const e = f.entry("SubnetIdentitiesV3");
  const raw = await stored2(f.layer, e.key(u16le(netuid)));
  if (!raw) return "";
  const id = f.registry.createType(f.registry.createLookupType(e.valueTypeId), hexToU8a7(raw));
  return plainText(new TextDecoder().decode(id.subnetName?.toU8a?.(true) ?? new Uint8Array()));
}
async function codeHash(f) {
  const code = hexToU8a7(
    await stored2(f.base.storage, RUNTIME_CODE) ?? await f.store.get(RUNTIME_CODE)
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", code));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function baseReport({ e, a, b, branches, control, split, fill, partly = false }) {
  const { f, netuid, real } = e;
  const sub = u16le(netuid);
  const epochBlock = a.built.number;
  const before = await readPots(f, a.start, netuid);
  const after = await readPots(f, b.start, netuid);
  const lastEpochBlock = toNumber(await stored2(a.start, f.entry("LastEpochBlock").key(sub)));
  const tempo = toNumber(await effective(f, a.start, "Tempo", sub));
  const blocks = epochBlock - lastEpochBlock;
  const perBlock = async (s) => toBig(await stored2(s.built.layer, s.f.entry("SubnetAlphaOutEmission").key(sub)));
  const full = async (pot, share, s) => pot + await perBlock(s) * share / ONE;
  const total = await perBlock(a) * BigInt(blocks - 1);
  const inPots = Object.values(before).reduce((x, y) => x + y, 0n) - before.gamma;
  const shares = f.has("SubnetEmissionWeights") ? await Promise.all([a, b].map(async (s) => (await readSplit(s.f, s.start, netuid)).split)) : null;
  const owner = shares ? {
    before: alpha(await full(before.owner, shares[0].owner, a)),
    after: alpha(await full(after.owner, shares[1].owner, b))
  } : { before: alpha(before.owner), after: alpha(after.owner) };
  const sides = (pick) => ({ before: alpha(pick(a.pay)), after: alpha(pick(b.pay)) });
  const slots = await slotReports(
    netuid,
    a,
    b,
    partly && blocks < tempo ? MOVED_ALPHA * blocks / tempo : MOVED_ALPHA
  );
  const { comparison: _, alone: __, ...check } = control;
  return {
    version: 1,
    notForecast: `Epoch ${real.number}, which already happened. Not a forecast of the next one.`,
    netuid,
    subnetName: await subnetName(f, netuid),
    epochBlock,
    blockHash: real.hash,
    mode: "rewind",
    epochMode: { control: a.mode, changed: b.mode },
    pot: {
      blocks,
      of: tempo,
      dividedAgain: split !== void 0,
      control: potsAlpha(before),
      changed: potsAlpha(after),
      ...split && {
        split: Object.fromEntries(
          SPLIT_PARTS.map((p) => [p, { before: percentOf(split.old[p]), after: percentOf(split.next[p]) }])
        )
      }
    },
    fill: fill ? { control: potsAlpha(fill.control), changed: potsAlpha(fill.changed) } : null,
    edits: branches.edits,
    control: check,
    slots,
    slotCount: Math.max(a.pay.slots.length, b.pay.slots.length),
    totals: {
      miners: sides((p) => p.miners),
      withheld: sides((p) => p.withheld),
      validatorsOwn: sides((p) => p.own),
      root: sides((p) => p.root),
      take: sides((p) => p.take),
      outside: sides((p) => p.outside),
      validators: sides(validatorsTotal),
      owner,
      neverPaidPercent: total > 0n ? Number((total - inPots) * 1000000n / total) / 1e4 : null
    }
  };
}
var sameSplit = ({ old, next }) => SPLIT_PARTS.every((p) => (old[p] > next[p] ? old[p] - next[p] : next[p] - old[p]) < ONE / 1000000n);
var whenToSend = (guard, f, netuid, change, head) => sendableFrom(guard, f, netuid, change).catch(
  (err) => ({
    status: "unconfirmed",
    source: "node",
    head,
    fromBlock: null,
    wait: null,
    text: `We could not confirm when you may send this: ${plainText(String(err.message), 160)}`
  })
);
async function whatIf(o) {
  const started = Date.now();
  const { netuid, change, guard = new Guard(), cache, onStep } = o;
  const last = await lastEpoch(guard, netuid, o.block);
  if (o.block !== void 0 && last.block !== o.block)
    throw new NoEpoch(
      `subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${last.block}`
    );
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep);
  const { f } = e;
  const sending = o.send === false ? Promise.resolve(null) : whenToSend(guard, f, netuid, change, last.head);
  try {
    const branches = new Branches(f);
    const split = await applyChange(branches, netuid, change);
    onStep?.(`change is in place before the epoch: ${change.text}`);
    const a = await runEpoch(e, f, branches.control);
    const b = await runEpoch(e, f, branches.changed);
    onStep?.(`ran the epoch of block ${last.block} twice, unchanged and changed`);
    const control = await checkControl(e, branches.control, a.built, onStep);
    onStep?.(`unchanged side: ${control.equal} of ${control.entries} values equal mainnet's`);
    let fill;
    if (split) {
      await loadNextBlock(f, { layer: a.built.layer, block: last.block });
      fill = {
        control: await fillOfNextBlock(f, a.built, netuid),
        changed: await fillOfNextBlock(f, a.built, netuid, split.wrote)
      };
      const off = fillDistance(fill.control, fill.changed, split.old, split.next);
      if (off > FILL_TOLERANCE)
        throw new NothingToMeasure(
          `the chain's own next block does not divide its output the way we divided the pots (${off} rao off), so the answer cannot be trusted`
        );
      onStep?.("the chain divides its next block in the same proportions");
    }
    const asked = await sending;
    const send = asked && o.asOf ? { ...asked, source: "snapshot", text: `${o.asOf} ${asked.text}` } : asked;
    const moves = change.kind === "setting" ? change.setting.moves : "miners and validators";
    const report = {
      ...await baseReport({ e, a, b, branches, control, split, fill }),
      kind: "change",
      runtime: { spec: f.spec, sha256: await codeHash(f), source: "chain", migrations: "none" },
      change: {
        kind: change.kind,
        text: change.text,
        moves,
        sender: change.kind === "setting" ? change.setting.sender : change.kind === "split" ? "owner" : null,
        inForce: change.kind === "split" ? sameSplit(split) : change.kind === "setting" && changesNothing(f, branches.wrote),
        wrote: branches.wrote,
        realCase: realCases(change)
      },
      send,
      next: "",
      timing: {
        seconds: (Date.now() - started) / 1e3,
        requests: guard.requests,
        throttled: guard.throttled
      }
    };
    return { ...report, next: nextStep(report) };
  } finally {
    await cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  }
}

// core/src/real-change.ts
var settingOf = (row) => {
  const found = SETTINGS.find((s) => s.timer === row.setting);
  if (!found) throw new Integrity(`dryfork does not know the setting ${row.setting}`);
  return found;
};
function* callsIn(call) {
  yield call;
  for (const arg of call.args ?? []) {
    const inner = Array.isArray(arg) ? arg : [arg];
    for (const c of inner) if (c?.section && c?.method) yield* callsIn(c);
  }
}
async function sentText(f, row, setting2, extrinsics) {
  for (const raw of extrinsics) {
    let tx;
    try {
      tx = f.registry.createType("Extrinsic", raw);
    } catch {
      continue;
    }
    for (const call of callsIn(tx.method)) {
      if (call.section !== "adminUtils" || call.method !== setting2.call) continue;
      if (Number(call.args[0]) !== row.netuid) continue;
      const value = call.args[1].toJSON();
      const typed = typeof value === "boolean" ? value ? "on" : "off" : String(value).toLowerCase();
      return `--set ${setting2.name}=${typed}`;
    }
  }
  throw new Integrity(`block ${row.call} holds no call that sets ${row.setting} on subnet ${row.netuid}`);
}
var differ = (a, b) => {
  const ours = (c) => new Map(c.differences.map((d) => [d.name + d.key, d.fork]));
  const [x, y] = [ours(a), ours(b)];
  return [.../* @__PURE__ */ new Set([...x.keys(), ...y.keys()])].filter(
    (k) => !(x.has(k) && y.has(k) && x.get(k) === y.get(k))
  ).length;
};
async function proveChange(row, o = {}) {
  const started = Date.now();
  const { cache, onStep } = o;
  const guard = o.guard ?? new Guard();
  const { netuid } = row;
  const setting2 = settingOf(row);
  const consensus = setting2.name === "epoch_consensus";
  const early = await openFork({ block: row.call - 1, guard, ...cache && { cache } });
  if (consensus) await loadNextBlock(early, { netuids: [netuid] });
  else await loadForCall(early, netuid);
  const text2 = await sentText(early, row, setting2, (await mainnetBlock(guard, row.call)).extrinsics);
  const change = parseChange(text2);
  const owner = await settingCall(early, early.layer, netuid, setting2, change.value);
  const learned = await applyCall(early, early.layer, {
    from: owner.from,
    call: owner.call,
    lift: timersOf(early, netuid, owner.timer).map(({ key: key2, value }) => [key2, value])
  });
  if (learned.error) throw new Error(`the owner's call fails on the block before it: ${learned.error}`);
  await cache?.save(early.store);
  onStep?.(`the owner sent ${text2} in block ${row.call}; it wrote ${learned.wrote.length} entries`);
  const e = await openEpoch({ netuid, block: row.epoch, guard, cache }, onStep);
  const { f } = e;
  const loadSeconds = (Date.now() - started) / 1e3;
  const pallet = f.entry("SubtensorModule.Keys").prefix.slice(0, 34);
  const putBack = [];
  const leftAlone = [];
  await f.store.loadKeys(learned.wrote.map(([k]) => k));
  for (const [key2, wrote] of learned.wrote) {
    if (!key2.startsWith(pallet)) continue;
    const before = await stored2(early.layer, key2);
    if (key2 === owner.timer) putBack.push([key2, before]);
    else if (before === wrote) continue;
    else if (await stored2(f.layer, key2) === wrote) putBack.push([key2, before]);
    else leftAlone.push(storageName(f, key2));
  }
  const start = f.layer.fork(putBack);
  const at = f.entry(setting2.entry).key(u16le(netuid));
  const was = row.changed ? row.before : await stored2(early.layer, at);
  const became = row.changed ? row.after : new Map(learned.wrote).get(at);
  if (became === void 0) throw new Integrity(`the owner's call did not write ${setting2.entry}`);
  if (await stored2(start, at) !== was)
    throw new Integrity(`after the put-back ${setting2.entry} is not what it was before the owner's call`);
  const b = new Branches(f, start);
  const hidden = consensus ? await hiddenWeights(f, start, netuid) : [];
  b.putAside = hidden.map((key2) => ({ label: "hidden weights sent after the real call", key: key2, value: null }));
  await (o.change ?? applyChange)(b, netuid, change);
  if (!o.change && await stored2(b.changed, at) !== became)
    throw new Integrity(`the change wrote another value to ${setting2.entry} than the owner's call did`);
  const withIt = await runEpoch(e, f, b.changed);
  const without = await runEpoch(e, f, b.control);
  onStep?.(`ran the epoch of block ${row.epoch} with the change and without it`);
  const check = await checkControl(e, b.changed, withIt.built, onStep);
  const bare2 = await checkControl(e, b.control, without.built, void 0, { replay: false });
  await cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  const changedEntries = differ(check.alone, bare2.alone);
  const equal = check.misses.length === 0;
  const { comparison, alone: _, checked: __, ...counts } = check;
  return {
    netuid,
    block: row.epoch,
    blockHash: e.real.hash,
    spec: f.spec,
    epochMode: withIt.mode,
    absent: comparison.absent,
    verdict: !equal ? "different" : changedEntries === 0 ? "made no difference" : check.transactions ? "equal with the block's transactions" : "equal",
    ...counts,
    realChange: {
      setting: row.setting,
      call: row.call,
      text: text2,
      putBack: putBack.map(([k]) => storageName(f, k)),
      leftAlone,
      hiddenAside: hidden.length,
      changedEntries
    },
    slots: (await slotReports(netuid, without, withIt)).filter((s) => s.moved),
    loadSeconds,
    seconds: (Date.now() - started) / 1e3,
    requests: guard.requests,
    throttled: guard.throttled
  };
}

// core/src/releases.ts
import { u8aToHex as u8aToHex7 } from "@polkadot/util";
var RELEASES = "https://github.com/RaoFoundation/subtensor/releases";
var API = "https://api.github.com/repos/RaoFoundation/subtensor/releases";
var sha256 = async (data) => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
};
var parseVersion = (text2) => {
  const m = /^v?(\d{1,6})$/.exec(text2);
  if (!m) throw new Usage(`"${text2}" is not a release: they are named v601, for example`);
  return Number(m[1]);
};
async function get(url, what, fetcher) {
  const r = await fetcher(url);
  if (r.status === 404) throw new Usage(`there is no release ${what}: see ${RELEASES}`);
  if (!r.ok) throw new NodeUnavailable(`GitHub answered ${r.status} for ${what}`);
  return r;
}
async function releasesBetween(from, to, fetcher = fetch) {
  const found = /* @__PURE__ */ new Set();
  for (let page = 1; page <= 10; page++) {
    const list2 = await (await get(`${API}?per_page=100&page=${page}`, "list", fetcher)).json();
    for (const { tag_name } of list2) if (/^v\d+$/.test(tag_name)) found.add(Number(tag_name.slice(1)));
    if (list2.length < 100 || Math.min(...found) <= from) break;
  }
  for (const v of [from, to]) if (!found.has(v)) throw new Usage(`there is no release v${v}: see ${RELEASES}`);
  if (from >= to) throw new Usage(`--from must be older than --to: v${from} is not older than v${to}`);
  return [...found].filter((v) => v >= from && v <= to).sort((a, b) => a - b);
}
async function fetchRelease(spec, { cache, fetcher = fetch } = {}) {
  const name = `v${spec}`;
  const at = `${RELEASES}/download/${name}`;
  const manifest = await (await get(`${at}/upgrade-manifest.json`, name, fetcher)).json();
  const expected = String(manifest.wasm_sha256 ?? "").replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(expected) || manifest.spec_version !== spec)
    throw new Integrity(`the manifest of release ${name} does not name its runtime`);
  let code = await cache?.load(expected);
  if (!code) {
    code = new Uint8Array(await (await get(`${at}/subtensor.wasm`, name, fetcher)).arrayBuffer());
    const actual = await sha256(code);
    if (actual !== expected)
      throw new Integrity(
        `release ${name} has another checksum than its manifest: ${actual}, not ${expected}`
      );
    await cache?.save(expected, code);
  }
  return {
    spec,
    sha256: expected,
    proposed: Number(manifest.proposal?.blockHeight ?? 0),
    code: u8aToHex7(code)
  };
}
async function versionAt(guard, block) {
  const hash = await guard.send("chain_getBlockHash", [block]);
  return (await guard.send("state_getRuntimeVersion", [hash])).specVersion;
}
async function liveSince(guard, { spec, proposed }, head) {
  let low = proposed;
  let step = 128;
  let high = Math.min(head, low + step);
  while (await versionAt(guard, high) < spec) {
    if (high >= head) return null;
    low = high;
    step *= 2;
    high = Math.min(head, high + step);
  }
  while (high - low > 1) {
    const mid = low + high >> 1;
    if (await versionAt(guard, mid) >= spec) high = mid;
    else low = mid;
  }
  return high;
}

// core/src/snapshot.ts
import { hexToU8a as hexToU8a8, u8aToHex as u8aToHex8 } from "@polkadot/util";
var END = "~";
var newState = () => ({ kv: /* @__PURE__ */ new Map(), bare: /* @__PURE__ */ new Set(), spans: [] });
var addSpan = (s, from, to) => {
  const all = [...s.spans, [from, to]].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  s.spans = [];
  for (const span of all) {
    const last = s.spans.at(-1);
    if (!last || span[0] > last[1]) s.spans.push([...span]);
    else if (span[1] > last[1]) last[1] = span[1];
  }
};
var spanAt = (s, key2) => s.spans.find(([from, to]) => from <= key2 && key2 < to);
var existing = (s) => {
  s.sorted ??= [...[...s.kv].filter(([, v]) => v !== null).map(([k]) => k), ...s.bare].sort();
  return s.sorted;
};
var above = (sorted, cursor) => {
  let [lo, hi] = [0, sorted.length];
  while (lo < hi) {
    const mid = lo + hi >> 1;
    if (sorted[mid] > cursor) hi = mid;
    else lo = mid + 1;
  }
  return lo;
};
var LIVE = /* @__PURE__ */ new Set(["chain_getFinalizedHead", "chain_getHeader"]);
var Snapshot = class _Snapshot {
  states = /* @__PURE__ */ new Map();
  answers = /* @__PURE__ */ new Map();
  #node;
  /** ask the node first where the chain's newest block is */
  #live;
  constructor({ node, live = false } = {}) {
    this.#node = node;
    this.#live = live;
  }
  /** the same content, in front of a node: what it lacks is read there */
  over(node, live = true) {
    const s = new _Snapshot({ ...node && { node }, live });
    for (const [k, v] of this.states) s.states.set(k, v);
    for (const [k, v] of this.answers) s.answers.set(k, v);
    return s;
  }
  async send(method, p) {
    const hash = { state_queryStorageAt: p[1], state_getStorage: p[1], state_getKeysPaged: p[3] }[method];
    if (hash) return this.#state(method, p, hash);
    const id = JSON.stringify([method, p]);
    const known = this.answers.get(id);
    const fresh = this.#live && this.#node && LIVE.has(method);
    if (known !== void 0 && !fresh) return known;
    try {
      const answer = await this.#ask(method, p);
      this.answers.set(id, answer);
      return answer;
    } catch (e) {
      if (known !== void 0 && e instanceof NodeUnavailable) return known;
      throw e;
    }
  }
  #at(hash) {
    const s = this.states.get(hash) ?? newState();
    this.states.set(hash, s);
    return s;
  }
  async #ask(method, p, what = `${method} ${JSON.stringify(p).slice(0, 200)}`, key2) {
    if (!this.#node) throw new OfflineRead(`the snapshot does not hold ${what}, and the network is off`, key2);
    return this.#node.send(method, p);
  }
  async #state(method, p, hash) {
    const s = this.#at(hash);
    if (method === "state_getKeysPaged") {
      const [prefix, count, cursor] = p;
      const from = cursor ?? prefix;
      const known = this.#page(s, prefix, count, from);
      if (known) return known;
      const keys2 = await this.#ask(method, p, `the keys after ${from}`, from);
      for (const k of keys2) if (!s.kv.has(k)) s.bare.add(k);
      addSpan(s, from, keys2.length < count ? prefix + END : keys2.at(-1));
      s.sorted = void 0;
      return keys2;
    }
    const keys = method === "state_getStorage" ? [p[0]] : p[0];
    const lacking = keys.filter((k) => this.#value(s, k) === void 0);
    if (lacking.length) {
      const r = await this.#ask("state_queryStorageAt", [lacking, hash], `the key ${lacking[0]}`, lacking[0]);
      const got = new Map(r[0]?.changes ?? []);
      for (const k of lacking) {
        if (!got.has(k)) continue;
        s.kv.set(k, got.get(k));
        s.bare.delete(k);
      }
      s.sorted = void 0;
    }
    if (method === "state_getStorage") return this.#value(s, p[0]) ?? null;
    const changes = keys.flatMap((k) => {
      const v = this.#value(s, k);
      return v === void 0 ? [] : [[k, v]];
    });
    return [{ block: hash, changes }];
  }
  #value(s, key2) {
    const v = s.kv.get(key2);
    if (v !== void 0 || s.bare.has(key2)) return v;
    const span = s.spans.find(([from, to]) => from < key2 && key2 <= to);
    return span ? null : void 0;
  }
  #page(s, prefix, count, cursor) {
    const span = spanAt(s, cursor);
    if (!span) return void 0;
    const sorted = existing(s);
    const out = [];
    for (let i = above(sorted, cursor); i < sorted.length && out.length < count; i++) {
      const k = sorted[i];
      if (k > span[1] || !k.startsWith(prefix)) break;
      out.push(k);
    }
    return out.length === count || span[1] >= prefix + END ? out : void 0;
  }
};
var text = new TextEncoder();
var Writer = class {
  #parts = [];
  bytes(u) {
    this.#parts.push(compactOf(u.length), u);
  }
  number(n) {
    this.#parts.push(compactOf(n));
  }
  done() {
    const out = new Uint8Array(this.#parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of this.#parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
};
var Reader2 = class {
  #u;
  #at = 0;
  constructor(u) {
    this.#u = u;
  }
  number() {
    const [after, n] = compactAt(this.#u, this.#at);
    this.#at = after;
    return n;
  }
  bytes() {
    const n = this.number();
    this.#at += n;
    return this.#u.subarray(this.#at - n, this.#at);
  }
};
var FORMAT = "dryfork snapshot 1";
var shared = (a, b) => {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
};
var bare = 1;
var empty = 0;
function pack(s) {
  const w = new Writer();
  w.bytes(text.encode(FORMAT));
  w.bytes(text.encode(JSON.stringify([...s.answers])));
  const codes = [...new Set([...s.states.values()].map((x) => x.kv.get(RUNTIME_CODE)).filter((c) => !!c))];
  w.number(codes.length);
  for (const c of codes) w.bytes(hexToU8a8(c));
  w.number(s.states.size);
  for (const [hash, state] of s.states) {
    w.bytes(hexToU8a8(hash));
    w.bytes(text.encode(JSON.stringify(state.spans)));
    w.number(codes.indexOf(state.kv.get(RUNTIME_CODE) ?? "") + 1);
    const keys = [...state.kv.keys(), ...state.bare].filter((k) => k !== RUNTIME_CODE).sort();
    w.number(keys.length);
    let last = new Uint8Array();
    for (const k of keys) {
      const u = hexToU8a8(k);
      const n = shared(last, u);
      w.number(n);
      w.bytes(u.subarray(n));
      last = u;
    }
    for (const k of keys) {
      const v = state.kv.get(k);
      if (v === void 0) w.number(bare);
      else if (v === null) w.number(empty);
      else {
        w.number(2);
        w.bytes(hexToU8a8(v));
      }
    }
  }
  return w.done();
}
function unpack(data) {
  const r = new Reader2(data);
  const decode = (u) => new TextDecoder().decode(u);
  if (decode(r.bytes()) !== FORMAT) throw new Integrity("this is not a snapshot dryfork can read");
  const s = new Snapshot();
  for (const [k, v] of JSON.parse(decode(r.bytes()))) s.answers.set(k, v);
  const codes = Array.from({ length: r.number() }, () => u8aToHex8(r.bytes()));
  for (let left = r.number(); left > 0; left--) {
    const state = newState();
    s.states.set(u8aToHex8(r.bytes()), state);
    state.spans = JSON.parse(decode(r.bytes()));
    const code = codes[r.number() - 1];
    let last = new Uint8Array();
    const keys = Array.from({ length: r.number() }, () => {
      const n = r.number();
      const rest = r.bytes();
      const u = new Uint8Array(n + rest.length);
      u.set(last.subarray(0, n));
      u.set(rest, n);
      last = u;
      return u8aToHex8(u);
    });
    for (const k of keys) {
      const kind = r.number();
      if (kind === bare) state.bare.add(k);
      else state.kv.set(k, kind === empty ? null : u8aToHex8(r.bytes()));
    }
    if (code) state.kv.set(RUNTIME_CODE, code);
  }
  return s;
}
var through = async (u, by) => new Uint8Array(
  await new Response(
    new Blob([u]).stream().pipeThrough(by)
  ).arrayBuffer()
);
var sha256Hex = async (u) => u8aToHex8(new Uint8Array(await crypto.subtle.digest("SHA-256", u))).slice(2);
async function sealSnapshot(s, facts) {
  const file = await through(pack(s), new CompressionStream("gzip"));
  const values = [...s.states.values()].flatMap((x) => [...x.kv.values()]);
  const code = [...s.states.values()].map((x) => x.kv.get(RUNTIME_CODE)).find((c) => !!c);
  return {
    file,
    manifest: {
      version: 1,
      ...facts,
      wasmSha256: code ? await sha256Hex(hexToU8a8(code)) : "",
      builtAt: (/* @__PURE__ */ new Date()).toISOString(),
      keys: values.length,
      knownEmpty: values.filter((v) => v === null).length,
      prefixes: [...s.states.values()].reduce((n, x) => n + x.spans.length, 0),
      expected: s.states.get(facts.blockHash)?.kv.size ?? 0,
      bytes: file.length,
      sha256: await sha256Hex(file)
    }
  };
}
async function openSnapshot(m, file) {
  if (m.version !== 1) throw new Integrity(`this snapshot has format ${m.version}; dryfork reads format 1`);
  const found = await sha256Hex(file);
  if (found !== m.sha256)
    throw new Integrity(
      `the snapshot of subnet ${m.netuid} is damaged or was changed: its SHA-256 is ${found}, and the manifest says ${m.sha256}`
    );
  return unpack(await through(file, new DecompressionStream("gzip")));
}
async function verifySnapshot(s, m, guard, { sample = 200, random = Math.random } = {}) {
  const different = [];
  const check = async (hash, keys) => {
    const { kv } = s.states.get(hash);
    for (let i = 0; i < keys.length; i += 1e3) {
      const part = keys.slice(i, i + 1e3);
      const r = await guard.send("state_queryStorageAt", [part, hash]);
      const got = new Map(r[0]?.changes ?? []);
      for (const k of part) if (got.get(k) !== kv.get(k)) different.push(k);
    }
  };
  const all = [...s.states].flatMap(
    ([hash, x]) => hash === m.blockHash ? [] : [...x.kv.keys()].filter((k) => k !== RUNTIME_CODE).map((k) => [hash, k])
  );
  const picked = Array.from(
    { length: Math.min(sample, all.length) },
    () => all[Math.floor(random() * all.length)]
  );
  for (const hash of new Set(picked.map(([h]) => h)))
    await check(hash, [...new Set(picked.filter(([h]) => h === hash).map(([, k]) => k))]);
  const expected = [...s.states.get(m.blockHash)?.kv.keys() ?? []];
  if (expected.length) await check(m.blockHash, expected);
  return { sampled: picked.length, expected: expected.length, different };
}

// core/src/tempo.ts
var DEFAULT_BLOCKS = 36;
var PUT_OFF = 5;
var KEEP_EVERY = 10;
async function fellSilent(f, netuid, was, is) {
  const sub = u16le(netuid);
  const list2 = async (layer, name) => boolList(await stored2(layer, f.entry(name).key(sub)));
  const [active, still] = [await list2(was, "Active"), await list2(is, "Active")];
  const permits = await list2(was, "ValidatorPermit");
  const stake = u16List(await stored2(was, f.entry("StakeWeight").key(sub)));
  const counted = active.flatMap((on, uid) => on && permits[uid] ? [uid] : []);
  const silent = counted.filter((uid) => !still[uid]);
  const sum2 = (uids) => uids.reduce((s, uid) => s + (stake[uid] ?? 0), 0);
  return {
    validators: silent.length,
    stakePercent: sum2(counted) ? 100 * sum2(silent) / sum2(counted) : 0
  };
}
async function whatIfTempo(o) {
  const started = Date.now();
  const { netuid, change, guard = new Guard(), cache, onStep } = o;
  const last = await lastEpoch(guard, netuid, o.block);
  if (o.block !== void 0 && last.block !== o.block)
    throw new NoEpoch(
      `subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${last.block}`
    );
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep);
  const { f, real } = e;
  const sub = u16le(netuid);
  const keep = () => cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  const sending = o.send === false ? Promise.resolve(null) : whenToSend(guard, f, netuid, change, last.head);
  try {
    const tempo = toNumber(await effective(f, f.layer, "Tempo", sub));
    const blocks = o.blocks ?? Math.min(DEFAULT_BLOCKS, tempo);
    if (!Number.isInteger(blocks) || blocks < 1 || blocks > tempo)
      throw new Usage(`--blocks takes 1 to ${tempo}: subnet ${netuid} runs its epoch every ${tempo} blocks`);
    const from = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: real });
    const control = await checkControl(e, f.layer, from, onStep);
    onStep?.(`the epoch this starts after: ${control.equal} of ${control.entries} values equal mainnet's`);
    const branches = new Branches(f, from.layer);
    const epochBlock = last.block + blocks;
    const early = blocks < tempo;
    if (early)
      await branches.applyToBoth(
        `epoch asked for in block ${epochBlock}, before its time`,
        f.entry("PendingEpochAt").key(sub),
        `0x${[...u64le(epochBlock)].map((b2) => b2.toString(16).padStart(2, "0")).join("")}`
      );
    const split = await applyChange(branches, netuid, change, {
      epochBlock,
      now: last.block,
      dividePots: false
    });
    onStep?.(`change is in place after block ${last.block}: ${change.text}`);
    const tip = (layer) => ({ number: last.block, hash: real.hash, layer });
    const tips = [tip(branches.control), tip(branches.changed)];
    const starts = [branches.control, branches.changed];
    const built = [];
    const ran = f.entry("LastMechansimStepBlock").key(sub);
    const did = async (b2) => toNumber(await stored2(b2.layer, ran)) === b2.number;
    for (let i = 1; ; i++) {
      await loadNextBlock(f, { layer: tips[0].layer, block: tips[0].number });
      for (const [side2, at] of tips.entries()) {
        starts[side2] = at.layer;
        const b2 = await buildBlock(f, at);
        built[side2] = b2;
        tips[side2] = {
          number: b2.number,
          hash: `0x${b2.number.toString(16).padStart(64, "0")}`,
          layer: b2.layer
        };
      }
      if (i % 5 === 0 || i === blocks) onStep?.(`built ${i} of ${blocks} blocks on both sides`);
      if (i % KEEP_EVERY === 0) await keep();
      const done = await Promise.all(built.map(did));
      if (done[0] !== done[1])
        throw new NothingToMeasure(
          `the epoch ran in block ${last.block + i} on one side only, so the two pots do not hold the same blocks`
        );
      if (done[0]) break;
      if (i >= blocks + PUT_OFF) throw new NoEpoch(`the epoch did not run by block ${last.block + i}`);
    }
    const mechanisms = async (layer) => toNumber(await effective(f, layer, "MechanismCountCurrent", sub)) || 1;
    const side = async (i) => ({
      f,
      start: starts[i],
      built: built[i],
      pay: await readPay(f, netuid, starts[i], built[i].layer),
      mode: await epochMode(f, starts[i], netuid),
      mechanisms: await mechanisms(starts[i])
    });
    const [a, b] = [await side(0), await side(1)];
    const send = await sending;
    const base = await baseReport({ e, a, b, branches, control, split, partly: true });
    const report = {
      ...base,
      kind: "change",
      mode: "tempo",
      notForecast: `Block ${a.built.number} of a fork, ${base.pot.blocks} blocks after the last real epoch we start from. Mainnet never had these blocks. Not a forecast.`,
      tempo: {
        startedAfter: last.block,
        early,
        silent: {
          control: await fellSilent(f, netuid, from.layer, a.built.layer),
          changed: await fellSilent(f, netuid, from.layer, b.built.layer)
        }
      },
      pot: { ...base.pot, dividedAgain: false },
      runtime: { spec: f.spec, sha256: await codeHash(f), source: "chain", migrations: "none" },
      change: {
        kind: change.kind,
        text: change.text,
        moves: change.kind === "setting" ? change.setting.moves : "miners and validators",
        sender: change.kind === "setting" ? change.setting.sender : change.kind === "split" ? "owner" : null,
        inForce: split ? sameSplit(split) : change.kind === "setting" && changesNothing(f, branches.wrote),
        wrote: branches.wrote,
        realCase: {
          source: "none",
          text: `No real case stands behind this mode${split ? "; the chain itself filled the pots under the new split" : ""}.`,
          cases: 0,
          equal: 0
        }
      },
      send,
      next: "",
      timing: {
        seconds: (Date.now() - started) / 1e3,
        requests: guard.requests,
        throttled: guard.throttled
      }
    };
    return { ...report, next: nextStep(report) };
  } finally {
    await keep();
  }
}

// core/src/upgrade.ts
import { hexToU8a as hexToU8a9 } from "@polkadot/util";
var isPassedOver = (r) => "skipped" in r;
async function recordedVersion(f, layer) {
  const raw = await stored2(layer, f.entry("System.LastRuntimeUpgrade").key());
  return raw ? compactAt(hexToU8a9(raw), 0)[1] : 0;
}
async function migrationsRunning(f, layer) {
  const names = [...f.entries.values()].filter((e) => !e.parts.length && /Migration$/.test(e.name));
  const held = await Promise.all(names.map(async (e) => await stored2(layer, e.key()) ? e.full : null));
  return held.filter((n) => n !== null);
}
async function comparePair(o, from, to, head) {
  const started = Date.now();
  const { netuid, guard, cache, onStep } = o;
  const live = await liveSince(guard, to, head);
  const last = await lastEpoch(guard, netuid, live ?? head);
  if (await versionAt(guard, last.block - 1) !== from.spec)
    return {
      from: from.spec,
      to: to.spec,
      skipped: `subnet ${netuid} had no epoch while v${from.spec} was live`
    };
  onStep?.(`v${to.spec} ${live ? `went live after block ${live}` : "is not live yet"}`);
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep);
  const { f } = e;
  try {
    const chain = await codeHash(f);
    if (chain !== from.sha256)
      throw new Integrity(`mainnet ran ${chain} as v${from.spec}, not the released ${from.sha256}`);
    const next = await withRuntime(f, to.code);
    if (next.spec !== to.spec) throw new Integrity(`release v${to.spec} calls itself ${next.spec}`);
    checkNames(next, READ_NAMES);
    await loadNextBlock(next);
    const branches = new Branches(f);
    const a = await runEpoch(e, f, branches.control);
    const b = await runEpoch(e, next, next.layer);
    onStep?.(`ran the epoch of block ${last.block} under v${from.spec} and v${to.spec}`);
    const recorded = await recordedVersion(next, b.built.layer);
    if (recorded !== to.spec)
      throw new Error(`the changed side recorded version ${recorded} after the block, not ${to.spec}`);
    const control = await checkControl(e, branches.control, a.built, onStep);
    onStep?.(`v${from.spec} side: ${control.equal} of ${control.entries} values equal mainnet's`);
    await loadNextBlock(f, { layer: a.built.layer, block: last.block });
    const fill = {
      control: await fillOfNextBlock(f, a.built, netuid),
      changed: await fillOfNextBlock(next, b.built, netuid)
    };
    const running = await migrationsRunning(next, b.built.layer);
    const side = (r, migrations) => ({
      spec: r.spec,
      sha256: r.sha256,
      source: "release",
      migrations
    });
    const report = {
      ...await baseReport({ e, a, b, branches, control, fill }),
      kind: "upgrade",
      runtime: side(from, "none"),
      upgradedTo: side(to, running.length ? "still running" : "run"),
      change: {
        kind: "runtime",
        text: `runtime v${from.spec} -> v${to.spec}`,
        moves: "miners and validators",
        sender: null,
        wrote: [],
        realCase: {
          source: "none",
          text: `Mainnet never ran this epoch under v${to.spec}, so only the v${from.spec} side is checked.`,
          cases: 0,
          equal: 0
        }
      },
      send: null,
      next: "",
      timing: {
        seconds: (Date.now() - started) / 1e3,
        requests: guard.requests,
        throttled: guard.throttled
      }
    };
    return { ...report, next: nextStep(report) };
  } finally {
    await cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  }
}
async function upgrade(o) {
  const guard = o.guard ?? new Guard();
  const options = { ...o.codes && { cache: o.codes }, ...o.fetcher && { fetcher: o.fetcher } };
  const versions = await releasesBetween(o.from, o.to, o.fetcher);
  const head = (await finalizedHead(guard)).number;
  const out = [];
  let from = await fetchRelease(versions[0], options);
  for (const spec of versions.slice(1)) {
    const to = await fetchRelease(spec, options);
    out.push(await comparePair({ ...o, guard }, from, to, head));
    from = to;
  }
  return out;
}
async function proveUpgradeBlock(spec, o = {}) {
  const guard = o.guard ?? new Guard();
  const release = await fetchRelease(spec, {
    ...o.codes && { cache: o.codes },
    ...o.fetcher && { fetcher: o.fetcher }
  });
  const live = await liveSince(guard, release, (await finalizedHead(guard)).number);
  if (live === null) throw new Usage(`v${spec} is not live on mainnet yet`);
  o.onStep?.(`v${spec} went live after block ${live}`);
  const forked = await openFork({ block: live, guard, ...o.cache && { cache: o.cache } });
  const f = await withRuntime(forked, release.code);
  const real = await mainnetBlock(guard, live + 1);
  await loadNextBlock(f);
  o.onStep?.(`loaded ${f.store.kv.size} values`);
  const parent = { number: f.block, hash: f.hash, layer: f.layer };
  const built = await buildBlock(f, parent, { like: real, transactions: real.extrinsics.slice(1) });
  await o.cache?.save(f.store);
  const outcomes = {};
  built.outcomes.forEach((outcome, i) => {
    const { method } = f.registry.createType("Extrinsic", real.extrinsics[i + 1]);
    const text2 = `${method.section}.${method.method}: ${applied(outcome) ? "applied" : outcome}`;
    outcomes[text2] = (outcomes[text2] ?? 0) + 1;
  });
  return {
    spec,
    sha256: release.sha256,
    block: real.number,
    blockHash: real.hash,
    recorded: await recordedVersion(f, built.layer),
    wholeBlock: await compareBlock(f, built, real.hash),
    transactions: {
      inBlock: built.outcomes.length,
      applied: built.outcomes.filter(applied).length,
      outcomes
    }
  };
}
export {
  ABSENT_UP_TO,
  ALICE,
  ARCHIVE,
  Branches,
  ChainRefused,
  DEFAULT_BLOCKS,
  DUST,
  ESCROW,
  FILL_TOLERANCE,
  Guard,
  Integrity,
  Layer,
  MAP_LENGTH,
  MECHANISM_STEP,
  MOVED_ALPHA,
  MOVED_PERCENT,
  NOT_IN_AN_EPOCH,
  NoBlock,
  NoEpoch,
  NodeUnavailable,
  NothingToMeasure,
  ONE,
  OfflineRead,
  POT_ENTRIES,
  READ_METHODS,
  READ_NAMES,
  RESULT_SET,
  RUNTIME_CODE,
  RefusedUpstream,
  SETTINGS,
  SPLIT_PARTS,
  Snapshot,
  Store,
  Unsafe,
  Usage,
  activityCutoff,
  alpha,
  answered,
  applied,
  applyCall,
  applyChange,
  ask,
  baseReport,
  blockOn,
  boolList,
  buildBlock,
  changesNothing,
  checkControl,
  checkNames,
  codeHash,
  compactAt,
  compactOf,
  compareBlock,
  compareEpoch,
  controlText,
  describeProof,
  describeReport,
  divideAgain,
  editOf,
  effective,
  epochBefore,
  epochMode,
  fellSilent,
  fetchRelease,
  fillDistance,
  fillOfNextBlock,
  finalizedHead,
  firstOpen,
  frozen,
  hiddenWeights,
  impersonate,
  isPassedOver,
  keeping,
  largestValidator,
  lastEpoch,
  liveSince,
  loadForCall,
  loadForTransactions,
  loadNextBlock,
  losers,
  mainnetBlock,
  makeEntry,
  mapPrefix,
  mechanismIndexes,
  minerPart,
  movedFloor,
  newSplit,
  nextStep,
  offeredChanges,
  openEpoch,
  openFork,
  openSnapshot,
  otherChanges,
  overLimit,
  ownerOf,
  pack,
  paidTo,
  parseChange,
  parseVersion,
  percent,
  percentOf,
  percentText,
  plainText,
  potEdits,
  potsMoved,
  proveChange,
  proveEpoch,
  proveUpgradeBlock,
  readAt,
  readEntries,
  readPay,
  readPots,
  readSplit,
  realCases,
  recordedVersion,
  refusal,
  refusalIn,
  releasesBetween,
  runEpoch,
  sameSplit,
  sealSnapshot,
  sendableFrom,
  settingCall,
  sha256,
  slightly,
  slotReports,
  splitCall,
  storageName,
  stored2 as stored,
  stripLength,
  subnetName,
  sumsOff,
  takeOf,
  timersOf,
  toBig,
  toNumber,
  totalPaid,
  tryBlocks,
  u16List,
  u16le,
  u32le,
  u64List,
  u64le,
  unpack,
  upgrade,
  validatorsTotal,
  verifySnapshot,
  versionAt,
  whatIf,
  whatIfTempo,
  whenToSend,
  winners,
  withRuntime,
  withoutSender
};
