#!/usr/bin/env node
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __commonJS = (cb, mod) => function __require2() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key2 of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key2) && key2 !== except)
        __defProp(to, key2, { get: () => from[key2], enumerable: !(desc = __getOwnPropDesc(from, key2)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// core/src/guard.ts
import { WsProvider } from "@polkadot/rpc-provider";
var ARCHIVE, READ_METHODS, RefusedUpstream, OfflineRead, NodeUnavailable, THROTTLED, LOST, sleep, MAX_IN_FLIGHT, CALM, MAX_CALM, Guard;
var init_guard = __esm({
  "core/src/guard.ts"() {
    "use strict";
    ARCHIVE = "wss://archive.chain.opentensor.ai:443";
    READ_METHODS = /* @__PURE__ */ new Set([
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
    RefusedUpstream = class extends Error {
      name = "RefusedUpstream";
    };
    OfflineRead = class extends Error {
      name = "OfflineRead";
      /** the storage key nobody can answer for */
      key;
      constructor(message, key2) {
        super(message);
        this.key = key2;
      }
    };
    NodeUnavailable = class extends Error {
      name = "NodeUnavailable";
    };
    THROTTLED = /work limit|rate limit|too many requests|\b429\b/i;
    LOST = /disconnected|timeout|no response|not connected|websocket/i;
    sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    MAX_IN_FLIGHT = 3;
    CALM = 8;
    MAX_CALM = 256;
    Guard = class {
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
            const up2 = await this.#open();
            this.requests++;
            const answer = await up2.send(method, params);
            this.#answeredAt = Date.now();
            this.#calm();
            return answer;
          } catch (e) {
            if (e instanceof OfflineRead) {
              const name = e.key && this.nameOf?.(e.key);
              throw name ? new OfflineRead(e.message.replace(e.key, `${name} (${e.key})`), e.key) : e;
            }
            const text2 = String(e?.message ?? e);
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
  }
});

// core/src/keys.ts
import { compactStripLength, hexToU8a, stringToU8a, u8aConcat, u8aToHex } from "@polkadot/util";
import { blake2AsU8a, xxhashAsU8a } from "@polkadot/util-crypto";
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
var RUNTIME_CODE, HASHERS, u16le, u32le, u64le, toNumber, compactAt, stored, listOf, u16List, u64List, boolList, toBig, compactOf, stripLength, MECHANISM_STEP, mechanismIndexes, mapPrefix;
var init_keys = __esm({
  "core/src/keys.ts"() {
    "use strict";
    RUNTIME_CODE = "0x3a636f6465";
    HASHERS = {
      Identity: (b) => b,
      Twox64Concat: (b) => u8aConcat(xxhashAsU8a(b, 64), b),
      Twox128: (b) => xxhashAsU8a(b, 128),
      Twox256: (b) => xxhashAsU8a(b, 256),
      Blake2_128: (b) => blake2AsU8a(b, 128),
      Blake2_128Concat: (b) => u8aConcat(blake2AsU8a(b, 128), b),
      Blake2_256: (b) => blake2AsU8a(b, 256)
    };
    u16le = (n) => new Uint8Array([n & 255, n >> 8]);
    u32le = (n) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n, true);
      return b;
    };
    u64le = (n) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
      return b;
    };
    toNumber = (h) => {
      if (!h || h.length <= 2) return 0;
      return Number(BigInt(`0x${h.slice(2).match(/../g).reverse().join("")}`));
    };
    compactAt = (u, o) => {
      const b = (i) => u[o + i] ?? 0;
      const mode = b(0) & 3;
      if (mode === 0) return [o + 1, b(0) >> 2];
      if (mode === 1) return [o + 2, (b(0) | b(1) << 8) >> 2];
      if (mode === 2) return [o + 4, (b(0) | b(1) << 8 | b(2) << 16 | b(3) * 2 ** 24) >>> 2];
      throw new Error("compact number too large");
    };
    stored = (raw) => {
      const u = hexToU8a(raw ?? "0x00");
      const [start, count] = compactAt(u, 0);
      return { view: new DataView(u.buffer, u.byteOffset, u.length), start, count };
    };
    listOf = (size, read2) => (raw) => {
      const { view, start, count } = stored(raw);
      return Array.from({ length: count }, (_, i) => read2(view, start + size * i));
    };
    u16List = listOf(2, (v, at) => v.getUint16(at, true));
    u64List = listOf(8, (v, at) => v.getBigUint64(at, true));
    boolList = listOf(1, (v, at) => v.getUint8(at) === 1);
    toBig = (h) => !h || h.length <= 2 ? 0n : BigInt(`0x${h.slice(2).match(/../g).reverse().join("")}`);
    compactOf = (n) => n < 64 ? new Uint8Array([n << 2]) : n < 16384 ? new Uint8Array([(n << 2 | 1) & 255, n >> 6]) : u32le(n * 4 + 2);
    stripLength = (u) => u8aToHex(compactStripLength(u)[1]);
    MECHANISM_STEP = 4096;
    mechanismIndexes = (netuid, mechanisms) => Array.from({ length: Math.max(1, mechanisms) }, (_, m) => netuid + MECHANISM_STEP * m);
    mapPrefix = (pallet, name) => u8aConcat(xxhashAsU8a(stringToU8a(pallet), 128), xxhashAsU8a(stringToU8a(name), 128));
  }
});

// core/src/store.ts
var MAP_LENGTH, PAGE, answered, firstAbove, Store;
var init_store = __esm({
  "core/src/store.ts"() {
    "use strict";
    MAP_LENGTH = 66;
    PAGE = 1e3;
    answered = (got, key2) => {
      const value = got.get(key2);
      if (value === void 0) throw new Error(`the node left a key out of its answer: ${key2}`);
      return value;
    };
    firstAbove = (sorted, cursor) => {
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = lo + hi >> 1;
        if (sorted[mid] > cursor) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    Store = class {
      guard;
      hash;
      kv = /* @__PURE__ */ new Map();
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
        await this.onMiss?.(key2);
        await this.loadKeys([key2]);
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
  }
});

// core/src/layer.ts
var DELETED, Layer;
var init_layer = __esm({
  "core/src/layer.ts"() {
    "use strict";
    init_store();
    DELETED = "Deleted";
    Layer = class _Layer {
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
  }
});

// core/src/engine.ts
import { Api, Block, Blockchain } from "@acala-network/chopsticks-core";
import { stringToU8a as stringToU8a2, u8aConcat as u8aConcat2, u8aToHex as u8aToHex2 } from "@polkadot/util";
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
async function withRuntime(f, code2) {
  const layer = f.layer.fork([[RUNTIME_CODE, code2]]);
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
async function buildBlock(f, parent, { like, transactions = [] } = {}) {
  const number = parent.number + 1;
  const read2 = async (name) => {
    const v = await parent.layer.get(f.entry(name).key());
    return v === "Deleted" ? void 0 : v;
  };
  let logs;
  let timestamp;
  if (like) {
    logs = like.header.digest.logs.filter((l) => l.startsWith(AURA_LOG));
    timestamp = like.extrinsics[0];
  } else {
    const slot = toNumber(await read2("Aura.CurrentSlot")) + 1;
    logs = [u8aToHex2(u8aConcat2(new Uint8Array([6]), stringToU8a2("aura"), new Uint8Array([32]), u64le(slot)))];
    const now = toNumber(await read2("Timestamp.Now")) + 12e3;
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
  keep((await work.call("Core_initialize_block", [header.toHex()])).storageDiff);
  const inherent = await work.call("BlockBuilder_apply_extrinsic", [timestamp]);
  if (!inherent.result.startsWith("0x0000"))
    throw new Error(`the runtime refused the timestamp: ${inherent.result}`);
  keep(inherent.storageDiff);
  const outcomes = [];
  for (const tx of transactions) {
    try {
      const r = await work.call("BlockBuilder_apply_extrinsic", [tx]);
      outcomes.push(r.result);
      if (applied(r.result)) keep(r.storageDiff);
    } catch (e) {
      outcomes.push(`cannot run here: ${String(e.message).slice(0, 160)}`);
    }
  }
  keep((await work.call("BlockBuilder_finalize_block", [])).storageDiff);
  const diff = new Map(Object.entries(await work.storageDiff()));
  return { number, layer: parent.layer.fork(diff), diff, outcomes };
}
var NoBlock, StoreProvider, blockOn, stored2, effective, placeholderHash, AURA_LOG, applied;
var init_engine = __esm({
  "core/src/engine.ts"() {
    "use strict";
    init_guard();
    init_keys();
    init_layer();
    init_store();
    NoBlock = class extends Error {
      name = "NoBlock";
    };
    StoreProvider = class {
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
    blockOn = (f, layer, number = f.block, hash = f.hash) => new Block(f.chain, number, hash, f.base, {
      header: void 0,
      extrinsics: [],
      storage: layer
    });
    stored2 = async (layer, key2) => {
      const v = await layer.get(key2);
      return !v || v === "Deleted" ? null : v;
    };
    effective = async (f, layer, name, ...parts) => {
      const e = f.entry(name);
      return await stored2(layer, e.key(...parts)) ?? e.fallback;
    };
    placeholderHash = (n) => `0x${n.toString(16).padStart(64, "0")}`;
    AURA_LOG = "0x06";
    applied = (outcome) => outcome.startsWith("0x00");
  }
});

// core/src/calls.ts
import { hexToU8a as hexToU8a2 } from "@polkadot/util";
async function editOf(f, layer, label, key2, after, branch) {
  return { label, name: storageName(f, key2), key: key2, before: await stored2(layer, key2), after, branch };
}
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
  const r = await blockOn(f, during).call("BlockBuilder_apply_extrinsic", [tx]);
  const error = refusal(f, r.result) ?? sudoRefusal(f, r.storageDiff);
  const system = f.entry("System.Number").prefix.slice(0, 34);
  const accounts = f.entry("System.Account").prefix;
  const wrote = r.storageDiff.filter(
    ([k]) => k !== EXTRINSIC_INDEX && (!k.startsWith(system) || k.startsWith(accounts))
  );
  return { error, wrote: error ? [] : wrote.map(([k, v]) => [k, v ?? null]) };
}
var storageName, EXTRINSIC_INDEX, PLACEHOLDER, errorName;
var init_calls = __esm({
  "core/src/calls.ts"() {
    "use strict";
    init_engine();
    init_store();
    storageName = (f, key2) => f.byPrefix.get(key2.slice(0, MAP_LENGTH))?.full ?? key2;
    EXTRINSIC_INDEX = "0x3a65787472696e7369635f696e646578";
    PLACEHOLDER = new Uint8Array(64).fill(205);
    PLACEHOLDER.set([222, 173, 190, 239]);
    errorName = (f, e) => {
      if (!e.isModule) return e.toString();
      const { section, name } = f.registry.findMetaError(e.asModule);
      return `${section}.${name}`;
    };
  }
});

// core/src/errors.ts
var Usage, Integrity, NothingToMeasure, ChainRefused, Unsafe;
var init_errors = __esm({
  "core/src/errors.ts"() {
    "use strict";
    Usage = class extends Error {
      name = "Usage";
    };
    Integrity = class extends Error {
      name = "Integrity";
    };
    NothingToMeasure = class extends Error {
      name = "NothingToMeasure";
    };
    ChainRefused = class extends Error {
      name = "ChainRefused";
      /** the chain's error, for example "subtensorModule.TxRateLimitExceeded" */
      reason;
      constructor(what, reason, hint = "") {
        super(`the chain refused ${what}: ${reason}${hint && `. ${hint}`}`);
        this.reason = reason;
      }
    };
    Unsafe = class extends Error {
      name = "Unsafe";
    };
  }
});

// core/src/change.ts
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
var SPLIT_PARTS, bad, oneOf, onOff, whole, list, pair, setting, ALL, VALIDATORS, SETTINGS, NOT_IN_AN_EPOCH, parseSetting, parseSplit, parseSlot, parseStake, parseWeights;
var init_change = __esm({
  "core/src/change.ts"() {
    "use strict";
    init_errors();
    SPLIT_PARTS = ["burn", "recycle", "owner", "validator", "miner"];
    bad = (name, accepts, text2) => new Usage(`${name} takes ${accepts}, not "${text2}"`);
    oneOf = (words) => (text2) => Object.hasOwn(words, text2) ? words[text2] : void 0;
    onOff = oneOf({ on: true, off: false });
    whole = (text2) => /^\d{1,15}$/.test(text2) ? Number(text2) : void 0;
    list = (text2) => {
      const values = text2.split(",").map((t) => whole(t.trim()));
      return values.every((v) => v !== void 0) ? values : void 0;
    };
    pair = (text2) => {
      const values = list(text2);
      return values?.length === 2 ? values : void 0;
    };
    setting = (name, call, entry, timer, moves, accepts, parse, more = {}) => ({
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
    ALL = "miners and validators";
    VALIDATORS = "validators only";
    SETTINGS = [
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
    NOT_IN_AN_EPOCH = {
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
    parseSetting = (text2, body) => {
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
    parseSplit = (text2, body) => {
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
    parseSlot = (name, text2) => {
      const uid = whole(text2);
      if (uid === void 0 || uid > 65535) throw new Usage(`${name} needs a slot number, not "${text2}"`);
      return uid;
    };
    parseStake = (text2, body) => {
      const m = /^(\d+)=([+-])(\d+)(?:\.(\d{1,9}))?$/.exec(body);
      if (!m) throw new Usage(`--stake needs slot=+TAO or slot=-TAO, for example 12=+100, not "${body}"`);
      const rao = BigInt(m[3]) * 1000000000n + BigInt((m[4] ?? "").padEnd(9, "0"));
      if (rao === 0n) throw new Usage("--stake needs an amount above 0");
      return { kind: "stake", text: text2, uid: parseSlot("--stake", m[1]), rao: m[2] === "-" ? -rao : rao };
    };
    parseWeights = (text2, body) => {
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
  }
});

// core/src/pots.ts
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
function divideAgain(pots, old, next) {
  const untouched = old.miner + old.owner;
  let total;
  if (untouched > 0n) total = (pots.miner + pots.owner) * ONE / untouched;
  else if (old.validator > 0n) total = (pots.validator + pots.root) * ONE / old.validator;
  else throw new NothingToMeasure("the split in force fills no pot, so there is nothing to divide again");
  if (pots.validator === 0n && old.validator > 0n && pots.root > 0n && next.validator !== old.validator)
    throw new NothingToMeasure(
      "root took the validators' whole share in this epoch, so its full part cannot be read from the pots"
    );
  const validator = pots.validator + total * next.validator / ONE - total * old.validator / ONE;
  if (validator < 0n)
    throw new NothingToMeasure(
      "the validators' new share would not cover root's part, and the chain refuses that"
    );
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
function fillDistance(was, is, old, next) {
  const expected = divideAgain(was, old, next).pots;
  const off = ["miner", "owner", "validator", "root"].map((p) => {
    const d = is[p] - expected[p];
    return d < 0n ? -d : d;
  });
  return off.reduce((a, b) => a > b ? a : b, 0n);
}
var ONE, POT_ENTRIES, partsOf, percentOf, potEdits, hex, FILL_TOLERANCE;
var init_pots = __esm({
  "core/src/pots.ts"() {
    "use strict";
    init_change();
    init_engine();
    init_errors();
    init_keys();
    ONE = 2n ** 64n - 1n;
    POT_ENTRIES = {
      miner: "PendingServerEmission",
      validator: "PendingValidatorEmission",
      root: "PendingRootAlphaDivs",
      owner: "PendingOwnerCut",
      gamma: "PendingGammaEmission"
    };
    partsOf = (percent2) => BigInt(Math.round(percent2 * 1e6)) * ONE / 100000000n;
    percentOf = (parts) => Number(parts * 10000000n / ONE) / 1e5;
    potEdits = (f, netuid, before, after) => Object.keys(POT_ENTRIES).filter((p) => before[p] !== after[p]).map((p) => ({ pot: p, key: f.entry(POT_ENTRIES[p]).key(u16le(netuid)), value: hex(u64le(after[p])) }));
    hex = (u) => `0x${[...u].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    FILL_TOLERANCE = 5n;
  }
});

// core/src/apply.ts
import { hexToU8a as hexToU8a3, u8aConcat as u8aConcat3, u8aToHex as u8aToHex3 } from "@polkadot/util";
async function ownerOf(f, layer, netuid) {
  const owner = await stored2(layer, f.entry("SubnetOwner").key(u16le(netuid)));
  if (!owner) throw new Usage(`subnet ${netuid} has no owner`);
  return owner;
}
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
async function applyChange(b, netuid, change2) {
  const { f } = b;
  if (change2.kind === "setting") {
    const { setting: setting2, value } = change2;
    const { from, call, timer } = await settingCall(f, b.changed, netuid, setting2, value);
    const waiting = setting2.name === "epoch_consensus" ? await hiddenWeights(f, b.changed, netuid) : [];
    const lift = [...timersOf(f, netuid, timer), ...b.putAside];
    await b.callOnChanged(
      change2.text,
      { from, call, lift },
      () => waiting.length ? "The mode cannot change while hidden weights wait to be revealed, and some always wait on a subnet with commit-reveal on; mainnet would refuse this call too" : `Accepted values: ${setting2.accepts}`
    );
    return;
  }
  if (change2.kind === "split") return applySplit(b, netuid, change2);
  if (change2.kind === "silence") return void await applySilence(b, netuid, change2.uid, change2.text);
  if (change2.kind === "stake") return void await applyStake(b, netuid, change2);
  for (const row of change2.rows) await applyWeights(b, netuid, row);
}
async function applySplit(b, netuid, change2) {
  const { f } = b;
  const { split: old, gamma } = await readSplit(f, b.changed, netuid);
  const next = newSplit(old, gamma, change2.parts);
  const { from, call, timer } = await splitCall(f, b.changed, netuid, next);
  const lastEpoch2 = toNumber(await stored2(b.changed, f.entry("LastEpochBlock").key(u16le(netuid))));
  const lastChange = toNumber(await stored2(b.changed, timer));
  if (lastChange > lastEpoch2) {
    const tempo = toNumber(await effective(f, b.changed, "Tempo", u16le(netuid)));
    throw new NothingToMeasure(
      `this pot was filled under two splits: the owner changed it in block ${lastChange}, after the epoch in block ${lastEpoch2}. The first epoch with one split is due about block ${lastEpoch2 + 2 * tempo}`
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
  const wrote = await b.callOnChanged(change2.text, { from, call, lift: timersOf(f, netuid, timer) });
  for (const { pot, key: key2, value } of potEdits(f, netuid, before, after))
    await b.applyToChanged(`${pot} pot, divided again by the new split`, key2, value);
  return { old, next, before, after, wrote };
}
async function applySilence(b, netuid, uid, text2) {
  const { f } = b;
  await hotkeyOf(f, b.changed, netuid, uid);
  const permits = boolList(await stored2(b.changed, f.entry("ValidatorPermit").key(u16le(netuid))));
  if (!permits[uid])
    throw new Usage(`slot ${uid} of subnet ${netuid} is not a validator, so it cannot go quiet`);
  const epochBlock = f.block + 1;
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
async function applyStake(b, netuid, change2) {
  const { f } = b;
  const hotkey = await hotkeyOf(f, b.changed, netuid, change2.uid);
  const tx = (await f.base.meta).tx.subtensorModule;
  if (change2.rao > 0n) {
    const key2 = f.entry("System.Account").key(hexToU8a3(ALICE));
    const raw = await stored2(b.changed, key2);
    const account = f.registry.createType("AccountInfo", raw ? hexToU8a3(raw) : void 0);
    const data = { ...account.data.toJSON(), free: (change2.rao + 10n * RAO).toString() };
    const funded = f.registry.createType("AccountInfo", {
      nonce: account.nonce,
      consumers: account.consumers,
      providers: Math.max(1, account.providers.toNumber()),
      sufficients: account.sufficients,
      data
    });
    await b.applyToBoth("test account funded, so that it can stake", key2, funded.toHex());
    await b.callOnChanged(change2.text, {
      from: ALICE,
      call: tx.addStake(hotkey, netuid, change2.rao.toString())
    });
    return;
  }
  const cold = await stored2(b.changed, f.entry("Owner").key(hexToU8a3(hotkey)));
  if (!cold) throw new Usage(`slot ${change2.uid} has no coldkey`);
  const price = toBig(
    (await blockOn(f, b.changed).call("SwapRuntimeApi_current_alpha_price", [
      u8aToHex3(u16le(netuid))
    ])).result
  );
  if (price === 0n) throw new NothingToMeasure(`subnet ${netuid} has no price for its alpha`);
  await b.callOnChanged(
    change2.text,
    { from: cold, call: tx.removeStake(hotkey, netuid, (-change2.rao * RAO / price).toString()) },
    () => `The stake is taken from the coldkey of slot ${change2.uid} itself`
  );
}
async function applyWeights(b, netuid, row) {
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
var ALICE, RAO, MECHANISM_EMISSION, ZERO, TIMELOCKED, Branches, enumKey, admin, timersOf, hotkeyOf;
var init_apply = __esm({
  "core/src/apply.ts"() {
    "use strict";
    init_calls();
    init_change();
    init_engine();
    init_errors();
    init_keys();
    init_pots();
    ALICE = "0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d";
    RAO = 1000000000n;
    MECHANISM_EMISSION = 8;
    ZERO = `0x${"00".repeat(8)}`;
    TIMELOCKED = "TimelockedWeightCommits";
    Branches = class {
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
    enumKey = (f, netuid, name) => {
      const e = f.entry("LastRateLimitedBlock");
      const type = f.registry.createLookupType(e.keyTypeId);
      return e.key(f.registry.createType(type, { OwnerHyperparamUpdate: [netuid, name] }).toU8a());
    };
    admin = async (f, name) => {
      const call = (await f.base.meta).tx.adminUtils?.[name];
      if (!call) throw new Usage(`runtime ${f.spec} has no call adminUtils.${name}`);
      return call;
    };
    timersOf = (f, netuid, timer) => [
      {
        label: "freeze window before an epoch, off for this call",
        key: f.entry("AdminFreezeWindow").key(),
        value: "0x0000"
      },
      {
        label: "epoch already announced, hidden for this call",
        key: f.entry("PendingEpochAt").key(u16le(netuid)),
        value: ZERO
      },
      ...timer ? [{ label: "wait since the owner's last change, off for this call", key: timer, value: null }] : []
    ];
    hotkeyOf = async (f, layer, netuid, uid) => {
      const hotkey = await stored2(layer, f.entry("Keys").key(u16le(netuid), u16le(uid)));
      if (hotkey) return hotkey;
      const slots = toNumber(await stored2(layer, f.entry("SubnetworkN").key(u16le(netuid))));
      throw new Usage(`subnet ${netuid} has no slot ${uid}: its slots are 0 to ${slots - 1}`);
    };
  }
});

// core/src/epochs.ts
import { u8aToHex as u8aToHex4 } from "@polkadot/util";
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
var key, plainText;
var init_epochs = __esm({
  "core/src/epochs.ts"() {
    "use strict";
    init_engine();
    init_errors();
    init_keys();
    key = (name, netuid) => u8aToHex4(mapPrefix("SubtensorModule", name)) + (netuid === void 0 ? "" : u8aToHex4(u16le(netuid)).slice(2));
    plainText = (text2, max = 60) => {
      const clean = [...text2].filter((c) => !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(c)).join("").replaceAll("::", ": :").trim();
      return clean.length > max ? `${clean.slice(0, max - 1)}\u2026` : clean;
    };
  }
});

// core/src/loader.ts
import { hexToU8a as hexToU8a4, stringToU8a as stringToU8a3, u8aConcat as u8aConcat4, u8aToHex as u8aToHex5 } from "@polkadot/util";
async function loadNextBlock(f, { layer = f.layer, block = f.block, netuids } = {}) {
  const { store } = f;
  const all = [...f.entries.values()];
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
  store.onMiss = async (key2) => {
    const e = f.byPrefix.get(key2.slice(0, MAP_LENGTH));
    if (!e) return;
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
  store.onMiss = async (key2) => {
    const e = f.byPrefix.get(key2.slice(0, MAP_LENGTH));
    if (e && bySubnet(e)) await store.loadKeys(subnets2.map((n) => e.key(n)));
    if (e?.parts.length === 2 && ["net", "mech"].includes(e.parts[0]) && e.parts[1] === "u16")
      await store.loadPrefix(key2.slice(0, MAP_LENGTH + 4));
  };
}
var SMALL_MAPS, WALKED, UNLISTED, ACCOUNT, palletAccount, ESCROW, subnetAccount, PULSE_WINDOW;
var init_loader = __esm({
  "core/src/loader.ts"() {
    "use strict";
    init_keys();
    init_store();
    SMALL_MAPS = [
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
    WALKED = ["Keys", "Weights", "Bonds", "AlphaDividendsPerSubnet", "RootAlphaDividendsPerSubnet"];
    UNLISTED = [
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
    ACCOUNT = 32;
    palletAccount = (text2) => {
      const u = new Uint8Array(ACCOUNT);
      u.set(stringToU8a3(text2));
      return u;
    };
    ESCROW = palletAccount("modlsubtensrbeta/esc");
    subnetAccount = (netuid) => {
      const u = palletAccount("modlsubtensr");
      u.set(u16le(netuid), 12);
      return u;
    };
    PULSE_WINDOW = [-1, 0, 1, 2, 3, 4, 5];
  }
});

// core/src/names.ts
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
var ABSENT_UP_TO, MINER_PAY_EVENT, hasEvent;
var init_names = __esm({
  "core/src/names.ts"() {
    "use strict";
    init_errors();
    ABSENT_UP_TO = {
      PendingGammaEmission: 486,
      SubnetGammaEmission: 486,
      SubnetEmissionWeights: 478,
      SubnetEpochConsensus: 473
    };
    MINER_PAY_EVENT = "IncentiveAlphaEmittedToMiners";
    hasEvent = (registry, name) => registry.metadata.pallets.some(
      (p) => p.name.toString() === "SubtensorModule" && p.events.isSome && registry.lookup.getSiType(p.events.unwrap().type).def.asVariant.variants.some((v) => v.name.toString() === name)
    );
  }
});

// core/src/pay.ts
import { hexToU8a as hexToU8a5 } from "@polkadot/util";
function takeOf(net, rate) {
  if (net === 0n || rate === 0n) return 0n;
  if (rate >= PER_U16) return 0n;
  let total = net * PER_U16 / (PER_U16 - rate);
  while (total - total * rate / PER_U16 < net) total++;
  while (total > net && total - 1n - (total - 1n) * rate / PER_U16 >= net) total--;
  return total - net;
}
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
var PER_U16, sum, minerPart, paidTo, validatorsTotal, alpha, totalPaid;
var init_pay = __esm({
  "core/src/pay.ts"() {
    "use strict";
    init_engine();
    init_keys();
    init_pots();
    PER_U16 = 65535n;
    sum = (list2) => list2.reduce((a, b) => a + b, 0n);
    minerPart = (s) => sum(s.miner);
    paidTo = (s) => (s.ownersSlot ? 0n : minerPart(s)) + s.own + s.root + s.take;
    validatorsTotal = (p) => p.own + p.root + p.take + p.outside;
    alpha = (rao) => Number(rao) / 1e9;
    totalPaid = (p) => alpha(p.miners + p.withheld + validatorsTotal(p));
  }
});

// core/src/offered.ts
async function offeredChanges({ f, netuid }) {
  const sub = u16le(netuid);
  const { split, gamma } = await readSplit(f, f.layer, netuid);
  const usual = newSplit(split, 0n, { owner: 18, validator: 41, burn: 0, recycle: 0, miner: "rest" });
  const near = (a, b) => (a > b ? a - b : b - a) < 2n ** 40n;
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
var DEFAULT_SPLIT, COMMON_SPLIT;
var init_offered = __esm({
  "core/src/offered.ts"() {
    "use strict";
    init_apply();
    init_engine();
    init_keys();
    init_pay();
    init_pots();
    DEFAULT_SPLIT = "--split owner=18,validator=41,miner=rest";
    COMMON_SPLIT = "--split miner=33,validator=rest";
  }
});

// core/src/results.ts
import { hexToU8a as hexToU8a6 } from "@polkadot/util";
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
var RESULT_SET, COMPARED, READ_NAMES, MINER_PAY, Reader, minerPay, writtenKeys;
var init_results = __esm({
  "core/src/results.ts"() {
    "use strict";
    init_engine();
    init_keys();
    init_names();
    init_store();
    RESULT_SET = {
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
    COMPARED = [
      ...Object.values(RESULT_SET).flat(),
      ...["TotalHotkeyAlpha", "SubnetOwnerHotkey", "SubnetworkN", "Keys", "MechanismCountCurrent"]
    ];
    READ_NAMES = [
      ...COMPARED,
      ...["SubnetOwner", "Owner", "Delegates", "Tempo", "SubnetAlphaOutEmission", "SubnetEmissionWeights"],
      ...["SubnetGammaEmission", "SubnetEpochConsensus", "ActivityCutoffFactorMilli", "PendingEpochAt"],
      ...["CommitRevealWeightsEnabled", "LastRateLimitedBlock", "AdminFreezeWindow", "TransactionKeyLastBlock"]
    ];
    MINER_PAY = "event IncentiveAlphaEmittedToMiners";
    Reader = class {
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
    minerPay = (f, raw, netuid) => [...f.registry.createType("Vec<EventRecord>", hexToU8a6(raw ?? "0x00"))].map((r) => r.event).filter((e) => e.section === "subtensorModule" && e.method === "IncentiveAlphaEmittedToMiners").filter((e) => mechanismIndexes(netuid, 16).includes(Number(e.data[0]))).map((e) => e.toHex());
    writtenKeys = (built) => [...built.diff.keys()].filter((k) => k !== RUNTIME_CODE);
  }
});

// core/src/prove.ts
async function openEpoch({ netuid, block, guard, cache }, onStep) {
  const f = await openFork({ block: block - 1, guard, ...cache && { cache } });
  const absent = checkNames(f, READ_NAMES);
  onStep?.(`forked mainnet at block ${block - 1}, runtime ${f.spec}`);
  const real = await mainnetBlock(guard, block);
  const { due } = await loadNextBlock(f);
  if (!due.includes(netuid)) throw new NoEpoch(`subnet ${netuid} had no epoch in block ${block}`);
  onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`);
  return { f, real, netuid, absent };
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
    const again = await buildBlock(f, parent, { like: real, transactions: real.extrinsics.slice(1) });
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
async function proveEpoch(o) {
  const started = Date.now();
  const { netuid, block, guard = new Guard(), cache, onStep } = o;
  const e = await openEpoch({ netuid, block, guard, cache }, onStep);
  const { f } = e;
  const loadSeconds = (Date.now() - started) / 1e3;
  const built = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: e.real });
  onStep?.(`built block ${block}: ${built.diff.size} values written`);
  const control2 = await checkControl(e, f.layer, built, onStep);
  const pay = await readPay(f, netuid, f.layer, built.layer);
  const paySumOff = await sumsOff(f, netuid, f.layer, built.layer, pay);
  await cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  const { transactions, comparison } = control2;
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
var NoEpoch;
var init_prove = __esm({
  "core/src/prove.ts"() {
    "use strict";
    init_engine();
    init_guard();
    init_loader();
    init_names();
    init_pay();
    init_results();
    NoEpoch = class extends Error {
      name = "NoEpoch";
    };
  }
});

// core/src/real-cases.json
var real_cases_default;
var init_real_cases = __esm({
  "core/src/real-cases.json"() {
    real_cases_default = {};
  }
});

// core/src/real-cases.ts
function realCases(change2) {
  if (change2.kind === "silence") return none("a validator that goes quiet leaves no record of a decision");
  if (change2.kind === "stake") return none("stake moves all the time, so no single move was repeated");
  if (change2.kind === "weights") return none("these are your weights, not a validator's real ones");
  if (change2.kind === "split") {
    const c2 = COUNTS.split;
    if (!c2?.cases) return none("no recorded split change was repeated yet");
    return {
      source: "C20",
      text: `${c2.equal} of ${c2.cases} real split changes on mainnet moved the pots as this rule says (arithmetic on mainnet's own numbers, not a fork run).`,
      ...c2
    };
  }
  const { name } = change2.setting;
  const id = name === "epoch_consensus" ? `${name}=${change2.value === "Null" ? "null" : "yuma"}` : name;
  const c = COUNTS[id];
  if (!c?.cases) return none(`no owner's change of ${id} that made a difference was repeated`);
  return {
    source: "C",
    text: `${c.equal} of ${c.cases} real owner changes of ${id} came out equal to mainnet when repeated.`,
    ...c
  };
}
var COUNTS, none;
var init_real_cases2 = __esm({
  "core/src/real-cases.ts"() {
    "use strict";
    init_real_cases();
    COUNTS = real_cases_default;
    none = (what) => ({
      source: "none",
      text: `No real case of this kind was checked: ${what}.`,
      cases: 0,
      equal: 0
    });
  }
});

// core/src/report-types.ts
var MOVED_PERCENT, MOVED_ALPHA;
var init_report_types = __esm({
  "core/src/report-types.ts"() {
    "use strict";
    MOVED_PERCENT = 1;
    MOVED_ALPHA = 1e-3;
  }
});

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
function nextStep(r) {
  const report = r;
  if (r.control.misses.length)
    return 'Do not act on this report: its unchanged side does not equal mainnet. Run "dryfork prove" on this epoch to see which values differ.';
  const lost = losers(report);
  const heavy = overLimit(report, 10);
  const what = r.kind === "upgrade" ? "before the next release" : "before you send this";
  if (heavy.length) return `${plural(heavy.length, "slot")} would lose more than 10%. Tell them ${what}.`;
  if (lost.length) return `${plural(lost.length, "slot")} would lose, none more than 10%. Tell them ${what}.`;
  if (winners(report).length) return "No slot would lose pay in this epoch.";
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
function describeReport(r, { max = 12 } = {}) {
  const out = [];
  const line = (label, text2) => out.push(`  ${label.padEnd(12)} ${text2}`);
  const down = losers(r);
  const up2 = winners(r);
  out.push(`Subnet ${r.netuid}${r.subnetName && ` (${r.subnetName})`}: ${r.change.text}`);
  out.push(r.notForecast, "");
  const slots = (title, list2) => {
    out.push(`${title} (${list2.length})`);
    for (const s of list2.slice(0, max))
      out.push(
        `  slot ${String(s.uid).padStart(4)}  ${s.role.join("+").padEnd(15)} ${amount(s.before).padStart(9)} -> ${amount(s.after).padStart(9)} alpha  ${percentText(s).padStart(8)}`
      );
    if (list2.length > max) out.push(`  and ${list2.length - max} more: use --json for all of them`);
    if (!list2.length) out.push("  nobody");
    out.push("");
  };
  slots("Lose", down);
  slots("Gain", up2);
  out.push(
    `A slot is listed when its pay changes by ${MOVED_PERCENT}% or more and is at least ${MOVED_ALPHA} alpha. Pay is what the chain assigned to the slot.`,
    ""
  );
  const { totals: t, pot } = r;
  line("miners", `${change(t.miners)} alpha`);
  if (t.withheld.before || t.withheld.after)
    line("held back", `${change(t.withheld)} alpha aimed at the owner's own slots`);
  line(
    "validators",
    `${change(t.validators)} alpha, of which ${change(t.outside)} to hotkeys without a slot here`
  );
  line("owner's cut", `${change(t.owner)} alpha`);
  if (t.neverPaidPercent) line("never paid", `${t.neverPaidPercent.toFixed(2)}% of the output reached no pot`);
  out.push("");
  line(
    "mode",
    `rewind: this epoch, run again${r.epochMode.control === r.epochMode.changed ? ` (${r.epochMode.control})` : ` (${r.epochMode.control} -> ${r.epochMode.changed})`}`
  );
  line(
    "pot",
    `mainnet's own ${pot.blocks} blocks${pot.dividedAgain ? ", divided again by the new split" : ""}`
  );
  if (pot.split)
    line(
      "split",
      Object.entries(pot.split).filter(([, w]) => w.before || w.after).map(([p, w]) => `${p} ${w.before.toFixed(1)}% -> ${w.after.toFixed(1)}%`).join(", ")
    );
  if (r.fill) {
    const { control: control2, changed } = r.fill;
    const text2 = Object.keys(control2).filter((p) => control2[p] || changed[p]).map((p) => `${p} ${amount(control2[p])} -> ${amount(changed[p])}`).join(", ");
    line("one block", `adds to the pots, in alpha: ${text2}`);
  }
  if (r.upgradedTo) line("migrations", r.upgradedTo.migrations);
  line(
    "runtime",
    `${r.runtime.spec}${r.upgradedTo ? ` -> ${r.upgradedTo.spec}` : ""}, sha256 ${(r.upgradedTo ?? r.runtime).sha256}`
  );
  line("unchanged", controlText(r.control));
  line("changed", r.change.realCase.text);
  line("edits we made", r.edits.length ? "" : "none");
  for (const e of r.edits)
    out.push(`    [${e.branch}] ${e.label}: ${e.name} ${shown(e.before)} -> ${shown(e.after)}`);
  if (r.send) line("sending it", r.send.text);
  else if (r.change.sender === "root") line("sending it", "an owner cannot send this: only root can");
  line("took", `${r.timing.seconds.toFixed(1)} s, ${plural(r.timing.requests, "read request")}`);
  out.push("", `Next: ${r.next}`);
  return out.join("\n");
}
var plural, amount, change, percentText, losers, winners, overLimit, potsMoved, shown;
var init_report = __esm({
  "core/src/report.ts"() {
    "use strict";
    init_report_types();
    plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    amount = (n) => n >= 100 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toFixed(4);
    change = (w) => `${amount(w.before)} -> ${amount(w.after)}`;
    percentText = (s) => s.pct === null ? s.after > 0 ? "new" : "0%" : s.pct >= 1e3 ? `x${(1 + s.pct / 100).toFixed(1)}` : `${s.pct > 0 ? "+" : ""}${s.pct.toFixed(1)}%`;
    losers = (r) => r.slots.filter((s) => s.moved && s.after < s.before).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0));
    winners = (r) => r.slots.filter((s) => s.moved && s.after > s.before).sort(
      (a, b) => (b.pct ?? Number.POSITIVE_INFINITY) - (a.pct ?? Number.POSITIVE_INFINITY) || b.after - a.after
    );
    overLimit = (r, limit) => losers(r).filter((s) => s.pct !== null && s.pct < -limit);
    potsMoved = (r) => {
      if (!r.fill) return [];
      const { control: control2, changed } = r.fill;
      return Object.keys(control2).filter((p) => {
        const most = Math.max(control2[p], changed[p]);
        return most > 0 && Math.abs(control2[p] - changed[p]) / most >= 1e-4;
      });
    };
    shown = (v) => v === null ? "nothing" : v.length > 40 ? `${v.slice(0, 40)}...` : v;
  }
});

// core/src/send.ts
import { u8aToHex as u8aToHex6 } from "@polkadot/util";
async function sendableFrom(guard, sibling, netuid, change2, at) {
  if (change2.kind !== "split" && change2.kind !== "setting") return null;
  if (change2.kind === "setting" && change2.setting.sender === "root") return null;
  const head = at ?? (await finalizedHead(guard)).number;
  const f = await openFork({ block: head, guard, sibling });
  if (change2.kind === "setting" && change2.setting.name === "epoch_consensus")
    await loadNextBlock(f, { netuids: [netuid] });
  else await loadForCall(f, netuid);
  const from = await ownerOf(f, f.layer, netuid);
  let owner;
  if (change2.kind === "setting") owner = await settingCall(f, f.layer, netuid, change2.setting, change2.value);
  else {
    const { split, gamma } = await readSplit(f, f.layer, netuid);
    owner = await splitCall(f, f.layer, netuid, newSplit(split, gamma, change2.parts));
  }
  return tryBlocks(f, netuid, head, { ...owner, from });
}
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
    status: now ? "now" : "later",
    head,
    fromBlock: first,
    wait: second - first,
    text: `${start} It is one try: after that, not again for ${second - first} blocks, if epochs keep their schedule.`
  };
}
var MECHANISM_WAIT, FAR, epochBefore, frozen, firstOpen;
var init_send = __esm({
  "core/src/send.ts"() {
    "use strict";
    init_apply();
    init_calls();
    init_engine();
    init_epochs();
    init_keys();
    init_loader();
    init_pots();
    MECHANISM_WAIT = 7200;
    FAR = 1e5;
    epochBefore = (s, b) => b < s.lastEpoch ? s.lastEpoch : s.lastEpoch + Math.floor((b - s.lastEpoch) / s.tempo) * s.tempo;
    frozen = (s, b) => s.tempo > 0 && epochBefore(s, b) + s.tempo - b < s.freeze;
    firstOpen = (s, b) => {
      for (let i = b; i < b + 2 * s.tempo + 1; i++) if (!frozen(s, i)) return i;
      return null;
    };
  }
});

// core/src/whatif.ts
import { hexToU8a as hexToU8a7 } from "@polkadot/util";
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
async function slotReports(netuid, a, b) {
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
      before: alpha(x.miner[id] ?? 0n),
      after: alpha(y.miner[id] ?? 0n),
      values: both(va.perMechanism[id], vb.perMechanism[id], uid)
    }));
    const changed = [values, ...mech.map((m) => m.values)].some(
      (v) => Object.values(v).some((x2) => x2.before !== x2.after)
    );
    const held = [minerPart(x), minerPart(y)];
    if (!before && !after && !held[0] && !held[1] && !changed) continue;
    const pct = percent(before, after);
    const large = Math.max(alpha(before), alpha(after)) >= MOVED_ALPHA;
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
  const code2 = hexToU8a7(
    await stored2(f.base.storage, RUNTIME_CODE) ?? await f.store.get(RUNTIME_CODE)
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", code2));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function baseReport({ e, a, b, branches, control: control2, split, fill }) {
  const { f, netuid, real } = e;
  const sub = u16le(netuid);
  const before = await readPots(f, a.start, netuid);
  const after = await readPots(f, b.start, netuid);
  const lastEpochBlock = toNumber(await stored2(a.start, f.entry("LastEpochBlock").key(sub)));
  const tempo = toNumber(await effective(f, a.start, "Tempo", sub));
  const blocks = real.number - lastEpochBlock;
  const perBlock = async (s) => toBig(await stored2(s.built.layer, s.f.entry("SubnetAlphaOutEmission").key(sub)));
  const full = async (pot, share, s) => pot + await perBlock(s) * share / ONE;
  const total = await perBlock(a) * BigInt(blocks);
  const inPots = Object.values(before).reduce((x, y) => x + y, 0n) - before.gamma;
  const shares = f.has("SubnetEmissionWeights") ? await Promise.all([a, b].map(async (s) => (await readSplit(s.f, s.start, netuid)).split)) : null;
  const owner = shares ? {
    before: alpha(await full(before.owner, shares[0].owner, a)),
    after: alpha(await full(after.owner, shares[1].owner, b))
  } : { before: alpha(before.owner), after: alpha(after.owner) };
  const sides = (pick) => ({ before: alpha(pick(a.pay)), after: alpha(pick(b.pay)) });
  const slots = await slotReports(netuid, a, b);
  const { comparison: _, alone: __, ...check } = control2;
  return {
    version: 1,
    notForecast: `Epoch ${real.number}, which already happened. Not a forecast of the next one.`,
    netuid,
    subnetName: await subnetName(f, netuid),
    epochBlock: real.number,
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
async function whatIf(o) {
  const started = Date.now();
  const { netuid, change: change2, guard = new Guard(), cache, onStep } = o;
  const last = await lastEpoch(guard, netuid, o.block);
  if (o.block !== void 0 && last.block !== o.block)
    throw new NoEpoch(
      `subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${last.block}`
    );
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep);
  const { f } = e;
  const sending = o.send === false ? Promise.resolve(null) : sendableFrom(guard, f, netuid, change2).catch(
    (err) => ({
      status: "unconfirmed",
      head: last.head,
      fromBlock: null,
      wait: null,
      text: `We could not confirm when you may send this: ${plainText(String(err.message), 160)}`
    })
  );
  try {
    const branches = new Branches(f);
    const split = await applyChange(branches, netuid, change2);
    onStep?.(`change is in place before the epoch: ${change2.text}`);
    const a = await runEpoch(e, f, branches.control);
    const b = await runEpoch(e, f, branches.changed);
    onStep?.(`ran the epoch of block ${last.block} twice, unchanged and changed`);
    const control2 = await checkControl(e, branches.control, a.built, onStep);
    onStep?.(`unchanged side: ${control2.equal} of ${control2.entries} values equal mainnet's`);
    let fill;
    if (split) {
      await loadNextBlock(f, { layer: a.built.layer, block: last.block, netuids: [] });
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
    const send = await sending;
    const moves = change2.kind === "setting" ? change2.setting.moves : "miners and validators";
    const report = {
      ...await baseReport({ e, a, b, branches, control: control2, split, fill }),
      kind: "change",
      runtime: { spec: f.spec, sha256: await codeHash(f), source: "chain", migrations: "none" },
      change: {
        kind: change2.kind,
        text: change2.text,
        moves,
        sender: change2.kind === "setting" ? change2.setting.sender : change2.kind === "split" ? "owner" : null,
        wrote: branches.wrote,
        realCase: realCases(change2)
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
var SLOT_LISTS, SLOT_FLAGS, lower, both, percent, potsAlpha;
var init_whatif = __esm({
  "core/src/whatif.ts"() {
    "use strict";
    init_apply();
    init_change();
    init_engine();
    init_epochs();
    init_errors();
    init_guard();
    init_keys();
    init_loader();
    init_pay();
    init_pots();
    init_prove();
    init_real_cases2();
    init_report();
    init_report_types();
    init_send();
    SLOT_LISTS = [
      "Incentive",
      "Consensus",
      "ConsensusByMechanism",
      "Dividends",
      "ValidatorTrust",
      "StakeWeight"
    ];
    SLOT_FLAGS = ["ValidatorPermit", "Active"];
    lower = (name) => name[0].toLowerCase() + name.slice(1);
    both = (a, b, uid) => Object.fromEntries(
      [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].map((name) => [
        name,
        { before: a[name]?.[uid] ?? null, after: b[name]?.[uid] ?? null }
      ])
    );
    percent = (before, after) => before === 0n ? null : Number((after - before) * 100000000n / before) / 1e6;
    potsAlpha = (p) => ({
      miner: alpha(p.miner),
      validator: alpha(p.validator),
      root: alpha(p.root),
      owner: alpha(p.owner),
      gamma: alpha(p.gamma)
    });
  }
});

// core/src/real-change.ts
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
  const change2 = parseChange(text2);
  const owner = await settingCall(early, early.layer, netuid, setting2, change2.value);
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
  await (o.change ?? applyChange)(b, netuid, change2);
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
var settingOf, differ;
var init_real_change = __esm({
  "core/src/real-change.ts"() {
    "use strict";
    init_apply();
    init_calls();
    init_change();
    init_engine();
    init_errors();
    init_guard();
    init_keys();
    init_loader();
    init_prove();
    init_whatif();
    settingOf = (row) => {
      const found = SETTINGS.find((s) => s.timer === row.setting);
      if (!found) throw new Integrity(`dryfork does not know the setting ${row.setting}`);
      return found;
    };
    differ = (a, b) => {
      const ours = (c) => new Map(c.differences.map((d) => [d.name + d.key, d.fork]));
      const [x, y] = [ours(a), ours(b)];
      return [.../* @__PURE__ */ new Set([...x.keys(), ...y.keys()])].filter(
        (k) => !(x.has(k) && y.has(k) && x.get(k) === y.get(k))
      ).length;
    };
  }
});

// core/src/releases.ts
import { u8aToHex as u8aToHex7 } from "@polkadot/util";
async function get(url, what, fetcher) {
  const r = await fetcher(url);
  if (r.status === 404) throw new Usage(`there is no release ${what}: see ${RELEASES}`);
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${what}`);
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
  let code2 = await cache?.load(expected);
  if (!code2) {
    code2 = new Uint8Array(await (await get(`${at}/subtensor.wasm`, name, fetcher)).arrayBuffer());
    const actual = await sha256(code2);
    if (actual !== expected)
      throw new Integrity(
        `release ${name} has another checksum than its manifest: ${actual}, not ${expected}`
      );
    await cache?.save(expected, code2);
  }
  return {
    spec,
    sha256: expected,
    proposed: Number(manifest.proposal?.blockHeight ?? 0),
    code: u8aToHex7(code2)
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
var RELEASES, API, sha256, parseVersion;
var init_releases = __esm({
  "core/src/releases.ts"() {
    "use strict";
    init_errors();
    RELEASES = "https://github.com/RaoFoundation/subtensor/releases";
    API = "https://api.github.com/repos/RaoFoundation/subtensor/releases";
    sha256 = async (data) => {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
      return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
    };
    parseVersion = (text2) => {
      const m = /^v?(\d{1,6})$/.exec(text2);
      if (!m) throw new Usage(`"${text2}" is not a release: they are named v601, for example`);
      return Number(m[1]);
    };
  }
});

// core/src/snapshot.ts
import { hexToU8a as hexToU8a8, u8aToHex as u8aToHex8 } from "@polkadot/util";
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
    const code2 = codes[r.number() - 1];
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
    if (code2) state.kv.set(RUNTIME_CODE, code2);
  }
  return s;
}
async function sealSnapshot(s, facts) {
  const file = await through(pack(s), new CompressionStream("gzip"));
  const values = [...s.states.values()].flatMap((x) => [...x.kv.values()]);
  const code2 = [...s.states].find(([, x]) => x.kv.has(RUNTIME_CODE))[1].kv.get(RUNTIME_CODE);
  return {
    file,
    manifest: {
      version: 1,
      ...facts,
      wasmSha256: await sha256Hex(hexToU8a8(code2)),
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
var END, newState, addSpan, spanAt, existing, above, LIVE, Snapshot, text, Writer, Reader2, FORMAT, shared, bare, empty, through, sha256Hex;
var init_snapshot = __esm({
  "core/src/snapshot.ts"() {
    "use strict";
    init_errors();
    init_guard();
    init_keys();
    END = "~";
    newState = () => ({ kv: /* @__PURE__ */ new Map(), bare: /* @__PURE__ */ new Set(), spans: [] });
    addSpan = (s, from, to) => {
      const all = [...s.spans, [from, to]].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
      s.spans = [];
      for (const span of all) {
        const last = s.spans.at(-1);
        if (!last || span[0] > last[1]) s.spans.push([...span]);
        else if (span[1] > last[1]) last[1] = span[1];
      }
    };
    spanAt = (s, key2) => s.spans.find(([from, to]) => from <= key2 && key2 < to);
    existing = (s) => {
      s.sorted ??= [...[...s.kv].filter(([, v]) => v !== null).map(([k]) => k), ...s.bare].sort();
      return s.sorted;
    };
    above = (sorted, cursor) => {
      let [lo, hi] = [0, sorted.length];
      while (lo < hi) {
        const mid = lo + hi >> 1;
        if (sorted[mid] > cursor) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    LIVE = /* @__PURE__ */ new Set(["chain_getFinalizedHead", "chain_getHeader"]);
    Snapshot = class _Snapshot {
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
    text = new TextEncoder();
    Writer = class {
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
    Reader2 = class {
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
    FORMAT = "dryfork snapshot 1";
    shared = (a, b) => {
      const n = Math.min(a.length, b.length);
      let i = 0;
      while (i < n && a[i] === b[i]) i++;
      return i;
    };
    bare = 1;
    empty = 0;
    through = async (u, by) => new Uint8Array(
      await new Response(
        new Blob([u]).stream().pipeThrough(by)
      ).arrayBuffer()
    );
    sha256Hex = async (u) => u8aToHex8(new Uint8Array(await crypto.subtle.digest("SHA-256", u))).slice(2);
  }
});

// core/src/upgrade.ts
import { hexToU8a as hexToU8a9 } from "@polkadot/util";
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
    const control2 = await checkControl(e, branches.control, a.built, onStep);
    onStep?.(`v${from.spec} side: ${control2.equal} of ${control2.entries} values equal mainnet's`);
    await loadNextBlock(f, { layer: a.built.layer, block: last.block, netuids: [] });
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
      ...await baseReport({ e, a, b, branches, control: control2, fill }),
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
var isPassedOver;
var init_upgrade = __esm({
  "core/src/upgrade.ts"() {
    "use strict";
    init_apply();
    init_engine();
    init_epochs();
    init_errors();
    init_guard();
    init_keys();
    init_loader();
    init_names();
    init_prove();
    init_releases();
    init_report();
    init_results();
    init_whatif();
    isPassedOver = (r) => "skipped" in r;
  }
});

// core/src/index.ts
var init_src = __esm({
  "core/src/index.ts"() {
    "use strict";
    init_apply();
    init_calls();
    init_change();
    init_engine();
    init_epochs();
    init_errors();
    init_guard();
    init_keys();
    init_layer();
    init_loader();
    init_names();
    init_offered();
    init_pay();
    init_pots();
    init_prove();
    init_real_cases2();
    init_real_change();
    init_releases();
    init_report();
    init_report_types();
    init_results();
    init_send();
    init_snapshot();
    init_store();
    init_upgrade();
    init_whatif();
  }
});

// core/src/cache.ts
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
var CODE, VERSION, DiskCache;
var init_cache = __esm({
  "core/src/cache.ts"() {
    "use strict";
    CODE = "0x3a636f6465";
    VERSION = 1;
    DiskCache = class {
      root;
      constructor(root = process.env.DRYFORK_CACHE ?? join(homedir(), ".cache", "dryfork", "v1")) {
        this.root = root;
      }
      async load(store) {
        try {
          const saved = JSON.parse(gunzipSync(await readFile(this.#state(store.hash))).toString());
          if (saved.version !== VERSION) return false;
          const code2 = saved.code && await readFile(this.#runtime(saved.code));
          if (code2 && createHash("sha256").update(code2).digest("hex") !== saved.code) return false;
          store.fromData(saved);
          if (code2) store.kv.set(CODE, `0x${code2.toString("hex")}`);
          return true;
        } catch {
          return false;
        }
      }
      async save(store) {
        const data = store.toData();
        const saved = { version: VERSION, ...data, kv: data.kv.filter(([k]) => k !== CODE) };
        const code2 = data.kv.find(([k]) => k === CODE)?.[1];
        if (code2) {
          const bytes = Buffer.from(code2.slice(2), "hex");
          saved.code = createHash("sha256").update(bytes).digest("hex");
          await this.#write(this.#runtime(saved.code), bytes);
        }
        await this.#write(this.#state(store.hash), gzipSync(JSON.stringify(saved)));
      }
      /** released runtimes share the folder with the ones read from the chain: same bytes, same name */
      codes = {
        load: async (sha) => {
          try {
            const code2 = await readFile(this.#runtime(sha));
            return createHash("sha256").update(code2).digest("hex") === sha ? code2 : null;
          } catch {
            return null;
          }
        },
        save: (sha, code2) => this.#write(this.#runtime(sha), code2)
      };
      #state(hash) {
        return join(this.root, "state", `${hash}.json.gz`);
      }
      #runtime(sha) {
        return join(this.root, "runtime", `${sha}.wasm`);
      }
      async #write(file, data) {
        await mkdir(join(file, ".."), { recursive: true });
        const partial = `${file}.${process.pid}.tmp`;
        await writeFile(partial, data);
        await rename(partial, file);
      }
    };
  }
});

// cli/src/dev-wallet.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join as join2 } from "node:path";
import { hexToU8a as hexToU8a10, u8aToHex as u8aToHex9 } from "@polkadot/util";
import {
  cryptoWaitReady,
  encodeAddress,
  keyExtractSuri,
  keyFromPath,
  mnemonicToMiniSecret,
  sr25519PairFromSeed
} from "@polkadot/util-crypto";
async function devKey(name) {
  await cryptoWaitReady();
  const { path } = keyExtractSuri(`${DEV_PHRASE}//${name}`);
  return keyFromPath(sr25519PairFromSeed(mnemonicToMiniSecret(DEV_PHRASE)), path, "sr25519");
}
async function writeDevWallet(home) {
  const { publicKey, secretKey } = await devKey("Alice");
  const open = {
    accountId: u8aToHex9(publicKey),
    publicKey: u8aToHex9(publicKey),
    ss58Address: address(publicKey),
    cryptoType: 1,
    accountType: "standard",
    signingScheme: "sr25519"
  };
  const secret = { ...open, privateKey: u8aToHex9(asBtcliKey(secretKey)) };
  const folder2 = join2(home, ".bittensor", "wallets", DEV_WALLET);
  mkdirSync(join2(folder2, "hotkeys"), { recursive: true, mode: 448 });
  const put = (name, value) => writeFileSync(join2(folder2, name), JSON.stringify(value), { mode: 384 });
  put("coldkey", secret);
  put("coldkeypub.txt", open);
  put(join2("hotkeys", "default"), secret);
  put(join2("hotkeys", "defaultpub.txt"), open);
}
var DEV_PHRASE, DEV_WALLET, address, asBtcliKey;
var init_dev_wallet = __esm({
  "cli/src/dev-wallet.ts"() {
    "use strict";
    DEV_PHRASE = "bottom drive obey lake curtain smoke basket hold race lonely fit walk";
    DEV_WALLET = "alice";
    address = (publicKey) => encodeAddress(typeof publicKey === "string" ? hexToU8a10(publicKey) : publicKey, 42);
    asBtcliKey = (secret) => {
      let scalar = 0n;
      for (let i = 31; i >= 0; i--) scalar = scalar << 8n | BigInt(secret[i]);
      scalar >>= 3n;
      const out = secret.slice();
      for (let i = 0; i < 32; i++, scalar >>= 8n) out[i] = Number(scalar & 255n);
      return out;
    };
  }
});

// node_modules/ws/lib/constants.js
var require_constants = __commonJS({
  "node_modules/ws/lib/constants.js"(exports, module) {
    "use strict";
    var BINARY_TYPES = ["nodebuffer", "arraybuffer", "fragments"];
    var hasBlob = typeof Blob !== "undefined";
    if (hasBlob) BINARY_TYPES.push("blob");
    module.exports = {
      BINARY_TYPES,
      CLOSE_TIMEOUT: 3e4,
      EMPTY_BUFFER: Buffer.alloc(0),
      GUID: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      hasBlob,
      kForOnEventAttribute: /* @__PURE__ */ Symbol("kIsForOnEventAttribute"),
      kListener: /* @__PURE__ */ Symbol("kListener"),
      kStatusCode: /* @__PURE__ */ Symbol("status-code"),
      kWebSocket: /* @__PURE__ */ Symbol("websocket"),
      NOOP: () => {
      }
    };
  }
});

// node_modules/ws/lib/buffer-util.js
var require_buffer_util = __commonJS({
  "node_modules/ws/lib/buffer-util.js"(exports, module) {
    "use strict";
    var { websocketMask, websocketUnmask } = __require("http");
    var {
      types: { isAnyArrayBuffer }
    } = __require("util");
    var { EMPTY_BUFFER } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    function concat(list2, totalLength) {
      if (list2.length === 0) return EMPTY_BUFFER;
      if (list2.length === 1) return list2[0];
      const target = Buffer.allocUnsafe(totalLength);
      let offset = 0;
      for (let i = 0; i < list2.length; i++) {
        const buf = list2[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function concatSlow(list2, totalLength) {
      if (list2.length === 0) return EMPTY_BUFFER;
      if (list2.length === 1) {
        const buf = list2[0];
        if (buf.length === buf.buffer.byteLength) return buf;
        const target2 = Buffer.allocUnsafeSlow(buf.length);
        target2.set(buf);
        return target2;
      }
      const target = Buffer.allocUnsafeSlow(totalLength);
      let offset = 0;
      for (let i = 0; i < list2.length; i++) {
        const buf = list2[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function _mask(source, mask, output, offset, length) {
      for (let i = 0; i < length; i++) {
        output[offset + i] = source[i] ^ mask[i & 3];
      }
    }
    function _unmask(buffer, mask) {
      for (let i = 0; i < buffer.length; i++) {
        buffer[i] ^= mask[i & 3];
      }
    }
    function toArrayBuffer(buf) {
      if (buf.length === buf.buffer.byteLength) {
        return buf.buffer;
      }
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    }
    function toBuffer(data) {
      toBuffer.readOnly = true;
      if (Buffer.isBuffer(data)) return data;
      let buf;
      if (isAnyArrayBuffer(data)) {
        buf = new FastBuffer(data);
      } else if (ArrayBuffer.isView(data)) {
        buf = new FastBuffer(data.buffer, data.byteOffset, data.byteLength);
      } else {
        buf = Buffer.from(data);
        toBuffer.readOnly = false;
      }
      return buf;
    }
    module.exports = {
      concat,
      concatSlow,
      mask: _mask,
      toArrayBuffer,
      toBuffer,
      unmask: _unmask
    };
    if (websocketMask) {
      module.exports.mask = function(source, mask, output, offset, length) {
        if (length < 24) _mask(source, mask, output, offset, length);
        else websocketMask(source, mask, output, offset, length);
      };
      module.exports.unmask = function(buffer, mask) {
        if (buffer.length < 24) _unmask(buffer, mask);
        else websocketUnmask(buffer, mask);
      };
    } else if (!process.env.WS_NO_BUFFER_UTIL) {
      try {
        const bufferUtil = __require("bufferutil");
        module.exports.mask = function(source, mask, output, offset, length) {
          if (length < 48) _mask(source, mask, output, offset, length);
          else bufferUtil.mask(source, mask, output, offset, length);
        };
        module.exports.unmask = function(buffer, mask) {
          if (buffer.length < 32) _unmask(buffer, mask);
          else bufferUtil.unmask(buffer, mask);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/limiter.js
var require_limiter = __commonJS({
  "node_modules/ws/lib/limiter.js"(exports, module) {
    "use strict";
    var kDone = /* @__PURE__ */ Symbol("kDone");
    var kRun = /* @__PURE__ */ Symbol("kRun");
    var Limiter = class {
      /**
       * Creates a new `Limiter`.
       *
       * @param {Number} [concurrency=Infinity] The maximum number of jobs allowed
       *     to run concurrently
       */
      constructor(concurrency) {
        this[kDone] = () => {
          this.pending--;
          this[kRun]();
        };
        this.concurrency = concurrency || Infinity;
        this.jobs = [];
        this.pending = 0;
      }
      /**
       * Adds a job to the queue.
       *
       * @param {Function} job The job to run
       * @public
       */
      add(job) {
        this.jobs.push(job);
        this[kRun]();
      }
      /**
       * Removes a job from the queue and runs it if possible.
       *
       * @private
       */
      [kRun]() {
        if (this.pending === this.concurrency) return;
        if (this.jobs.length) {
          const job = this.jobs.shift();
          this.pending++;
          job(this[kDone]);
        }
      }
    };
    module.exports = Limiter;
  }
});

// node_modules/ws/lib/permessage-deflate.js
var require_permessage_deflate = __commonJS({
  "node_modules/ws/lib/permessage-deflate.js"(exports, module) {
    "use strict";
    var zlib = __require("zlib");
    var bufferUtil = require_buffer_util();
    var Limiter = require_limiter();
    var { kStatusCode, NOOP } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    var TRAILER = Buffer.from([0, 0, 255, 255]);
    var kPerMessageDeflate = /* @__PURE__ */ Symbol("permessage-deflate");
    var kTotalLength = /* @__PURE__ */ Symbol("total-length");
    var kCallback = /* @__PURE__ */ Symbol("callback");
    var kBuffers = /* @__PURE__ */ Symbol("buffers");
    var windowBitsRegex = /^(?:[89]|1[0-5])$/;
    var zlibLimiter;
    var PerMessageDeflate2 = class {
      /**
       * Creates a PerMessageDeflate instance.
       *
       * @param {Object} [options] Configuration options
       * @param {(Boolean|Number)} [options.clientMaxWindowBits] Advertise support
       *     for, or request, a custom client window size
       * @param {Boolean} [options.clientNoContextTakeover=false] Advertise/
       *     acknowledge disabling of client context takeover
       * @param {Number} [options.concurrencyLimit=10] The number of concurrent
       *     calls to zlib
       * @param {Boolean} [options.isServer=false] Create the instance in either
       *     server or client mode
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {(Boolean|Number)} [options.serverMaxWindowBits] Request/confirm the
       *     use of a custom server window size
       * @param {Boolean} [options.serverNoContextTakeover=false] Request/accept
       *     disabling of server context takeover
       * @param {Number} [options.threshold=1024] Size (in bytes) below which
       *     messages should not be compressed if context takeover is disabled
       * @param {Object} [options.zlibDeflateOptions] Options to pass to zlib on
       *     deflate
       * @param {Object} [options.zlibInflateOptions] Options to pass to zlib on
       *     inflate
       */
      constructor(options) {
        this._options = options || {};
        this._threshold = this._options.threshold !== void 0 ? this._options.threshold : 1024;
        this._maxPayload = this._options.maxPayload | 0;
        this._isServer = !!this._options.isServer;
        this._deflate = null;
        this._inflate = null;
        this.params = null;
        if (!zlibLimiter) {
          const concurrency = this._options.concurrencyLimit !== void 0 ? this._options.concurrencyLimit : 10;
          zlibLimiter = new Limiter(concurrency);
        }
      }
      /**
       * @type {String}
       */
      static get extensionName() {
        return "permessage-deflate";
      }
      /**
       * Create an extension negotiation offer.
       *
       * @return {Object} Extension parameters
       * @public
       */
      offer() {
        const params = {};
        if (this._options.serverNoContextTakeover) {
          params.server_no_context_takeover = true;
        }
        if (this._options.clientNoContextTakeover) {
          params.client_no_context_takeover = true;
        }
        if (this._options.serverMaxWindowBits) {
          params.server_max_window_bits = this._options.serverMaxWindowBits;
        }
        if (this._options.clientMaxWindowBits) {
          params.client_max_window_bits = this._options.clientMaxWindowBits;
        } else if (this._options.clientMaxWindowBits == null) {
          params.client_max_window_bits = true;
        }
        return params;
      }
      /**
       * Accept an extension negotiation offer/response.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Object} Accepted configuration
       * @public
       */
      accept(configurations) {
        configurations = this.normalizeParams(configurations);
        this.params = this._isServer ? this.acceptAsServer(configurations) : this.acceptAsClient(configurations);
        return this.params;
      }
      /**
       * Releases all resources used by the extension.
       *
       * @public
       */
      cleanup() {
        if (this._inflate) {
          this._inflate.close();
          this._inflate = null;
        }
        if (this._deflate) {
          const callback = this._deflate[kCallback];
          this._deflate.close();
          this._deflate = null;
          if (callback) {
            callback(
              new Error(
                "The deflate stream was closed while data was being processed"
              )
            );
          }
        }
      }
      /**
       *  Accept an extension negotiation offer.
       *
       * @param {Array} offers The extension negotiation offers
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsServer(offers) {
        const opts = this._options;
        const accepted = offers.find((params) => {
          if (opts.serverNoContextTakeover === false && params.server_no_context_takeover || params.server_max_window_bits && (opts.serverMaxWindowBits === false || typeof opts.serverMaxWindowBits === "number" && opts.serverMaxWindowBits > params.server_max_window_bits) || typeof opts.clientMaxWindowBits === "number" && (typeof params.client_max_window_bits === "number" ? opts.clientMaxWindowBits > params.client_max_window_bits : !params.client_max_window_bits)) {
            return false;
          }
          return true;
        });
        if (!accepted) {
          throw new Error("None of the extension offers can be accepted");
        }
        if (opts.serverNoContextTakeover) {
          accepted.server_no_context_takeover = true;
        }
        if (opts.clientNoContextTakeover) {
          accepted.client_no_context_takeover = true;
        }
        if (typeof opts.serverMaxWindowBits === "number") {
          accepted.server_max_window_bits = opts.serverMaxWindowBits;
        }
        if (typeof opts.clientMaxWindowBits === "number") {
          accepted.client_max_window_bits = opts.clientMaxWindowBits;
        } else if (accepted.client_max_window_bits === true || opts.clientMaxWindowBits === false) {
          delete accepted.client_max_window_bits;
        }
        return accepted;
      }
      /**
       * Accept the extension negotiation response.
       *
       * @param {Array} response The extension negotiation response
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsClient(response) {
        if (response.length > 1) {
          throw new Error("Multiple extension negotiation responses");
        }
        const params = response[0];
        if (!params.client_no_context_takeover) {
          if (this._options.clientNoContextTakeover) {
            params.client_no_context_takeover = true;
          }
        } else if (this._options.clientNoContextTakeover === false) {
          throw new Error('Unexpected parameter "client_no_context_takeover"');
        }
        if (this._options.serverNoContextTakeover && !params.server_no_context_takeover) {
          throw new Error('Missing parameter "server_no_context_takeover"');
        }
        if (!params.client_max_window_bits) {
          if (typeof this._options.clientMaxWindowBits === "number") {
            params.client_max_window_bits = this._options.clientMaxWindowBits;
          }
        } else if (this._options.clientMaxWindowBits === false || typeof this._options.clientMaxWindowBits === "number" && params.client_max_window_bits > this._options.clientMaxWindowBits) {
          throw new Error(
            'Unexpected or invalid parameter "client_max_window_bits"'
          );
        }
        if (typeof this._options.serverMaxWindowBits === "number" && (!params.server_max_window_bits || params.server_max_window_bits > this._options.serverMaxWindowBits)) {
          throw new Error('Missing or invalid parameter "server_max_window_bits"');
        }
        return params;
      }
      /**
       * Normalize parameters.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Array} The offers/response with normalized parameters
       * @private
       */
      normalizeParams(configurations) {
        configurations.forEach((params) => {
          Object.keys(params).forEach((key2) => {
            let value = params[key2];
            if (value.length > 1) {
              throw new Error(`Parameter "${key2}" must have only a single value`);
            }
            value = value[0];
            if (key2 === "client_max_window_bits") {
              if (value !== true) {
                if (!windowBitsRegex.test(value)) {
                  throw new TypeError(
                    `Invalid value for parameter "${key2}": ${value}`
                  );
                }
                value = +value;
              } else if (!this._isServer) {
                throw new TypeError(
                  `Invalid value for parameter "${key2}": ${value}`
                );
              }
            } else if (key2 === "server_max_window_bits") {
              if (!windowBitsRegex.test(value)) {
                throw new TypeError(
                  `Invalid value for parameter "${key2}": ${value}`
                );
              }
              value = +value;
            } else if (key2 === "client_no_context_takeover" || key2 === "server_no_context_takeover") {
              if (value !== true) {
                throw new TypeError(
                  `Invalid value for parameter "${key2}": ${value}`
                );
              }
            } else {
              throw new Error(`Unknown parameter "${key2}"`);
            }
            params[key2] = value;
          });
        });
        return configurations;
      }
      /**
       * Decompress data. Concurrency limited.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      decompress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._decompress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Compress data. Concurrency limited.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      compress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._compress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Decompress data.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _decompress(data, fin, callback) {
        const endpoint = this._isServer ? "client" : "server";
        if (!this._inflate) {
          const key2 = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key2] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key2];
          this._inflate = zlib.createInflateRaw({
            ...this._options.zlibInflateOptions,
            windowBits
          });
          this._inflate[kPerMessageDeflate] = this;
          this._inflate[kTotalLength] = 0;
          this._inflate[kBuffers] = [];
          this._inflate.on("error", inflateOnError);
          this._inflate.on("data", inflateOnData);
        }
        this._inflate[kCallback] = callback;
        this._inflate.write(data);
        if (fin) this._inflate.write(TRAILER);
        this._inflate.flush(() => {
          if (!this._inflate) {
            return;
          }
          const concat = fin ? bufferUtil.concat : bufferUtil.concatSlow;
          const data2 = concat(this._inflate[kBuffers], this._inflate[kTotalLength]);
          if (this._inflate._readableState.endEmitted) {
            this._inflate.close();
            this._inflate = null;
          } else {
            this._inflate[kTotalLength] = 0;
            this._inflate[kBuffers] = [];
            if (fin && this.params[`${endpoint}_no_context_takeover`]) {
              this._inflate.reset();
            }
          }
          callback(null, data2);
        });
      }
      /**
       * Compress data.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _compress(data, fin, callback) {
        const endpoint = this._isServer ? "server" : "client";
        if (!this._deflate) {
          const key2 = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key2] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key2];
          this._deflate = zlib.createDeflateRaw({
            ...this._options.zlibDeflateOptions,
            windowBits
          });
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          this._deflate.on("data", deflateOnData);
        }
        this._deflate[kCallback] = callback;
        this._deflate.write(data);
        this._deflate.flush(zlib.Z_SYNC_FLUSH, () => {
          if (!this._deflate) {
            return;
          }
          let data2 = bufferUtil.concat(
            this._deflate[kBuffers],
            this._deflate[kTotalLength]
          );
          if (fin) {
            data2 = new FastBuffer(data2.buffer, data2.byteOffset, data2.length - 4);
          }
          this._deflate[kCallback] = null;
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          if (fin && this.params[`${endpoint}_no_context_takeover`]) {
            this._deflate.reset();
          }
          callback(null, data2);
        });
      }
    };
    module.exports = PerMessageDeflate2;
    function deflateOnData(chunk) {
      this[kBuffers].push(chunk);
      this[kTotalLength] += chunk.length;
    }
    function inflateOnData(chunk) {
      this[kTotalLength] += chunk.length;
      if (this[kPerMessageDeflate]._maxPayload < 1 || this[kTotalLength] <= this[kPerMessageDeflate]._maxPayload) {
        this[kBuffers].push(chunk);
        return;
      }
      this.removeListener("data", inflateOnData);
      this.removeListener("error", inflateOnError);
      this.on("error", NOOP);
      this.close();
      this[kPerMessageDeflate]._inflate = null;
      const err = new RangeError("Max payload size exceeded");
      err.code = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
      err[kStatusCode] = 1009;
      this[kCallback](err);
    }
    function inflateOnError(err) {
      this[kPerMessageDeflate]._inflate = null;
      err[kStatusCode] = 1007;
      this[kCallback](err);
    }
  }
});

// node_modules/ws/lib/validation.js
var require_validation = __commonJS({
  "node_modules/ws/lib/validation.js"(exports, module) {
    "use strict";
    var { isUtf8 } = __require("buffer");
    var { hasBlob } = require_constants();
    var tokenChars = [
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 0 - 15
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 16 - 31
      0,
      1,
      0,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      1,
      1,
      0,
      // 32 - 47
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      // 48 - 63
      0,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 64 - 79
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      1,
      1,
      // 80 - 95
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 96 - 111
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      1,
      0,
      1,
      0
      // 112 - 127
    ];
    function isValidStatusCode(code2) {
      return code2 >= 1e3 && code2 <= 1014 && code2 !== 1004 && code2 !== 1005 && code2 !== 1006 || code2 >= 3e3 && code2 <= 4999;
    }
    function _isValidUTF8(buf) {
      const len = buf.length;
      let i = 0;
      while (i < len) {
        if ((buf[i] & 128) === 0) {
          i++;
        } else if ((buf[i] & 224) === 192) {
          if (i + 1 === len || (buf[i + 1] & 192) !== 128 || (buf[i] & 254) === 192) {
            return false;
          }
          i += 2;
        } else if ((buf[i] & 240) === 224) {
          if (i + 2 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || buf[i] === 224 && (buf[i + 1] & 224) === 128 || // Overlong
          buf[i] === 237 && (buf[i + 1] & 224) === 160) {
            return false;
          }
          i += 3;
        } else if ((buf[i] & 248) === 240) {
          if (i + 3 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || (buf[i + 3] & 192) !== 128 || buf[i] === 240 && (buf[i + 1] & 240) === 128 || // Overlong
          buf[i] === 244 && buf[i + 1] > 143 || buf[i] > 244) {
            return false;
          }
          i += 4;
        } else {
          return false;
        }
      }
      return true;
    }
    function isBlob(value) {
      return hasBlob && typeof value === "object" && typeof value.arrayBuffer === "function" && typeof value.type === "string" && typeof value.stream === "function" && (value[Symbol.toStringTag] === "Blob" || value[Symbol.toStringTag] === "File");
    }
    module.exports = {
      isBlob,
      isValidStatusCode,
      isValidUTF8: _isValidUTF8,
      tokenChars
    };
    if (isUtf8) {
      module.exports.isValidUTF8 = function(buf) {
        return buf.length < 24 ? _isValidUTF8(buf) : isUtf8(buf);
      };
    } else if (!process.env.WS_NO_UTF_8_VALIDATE) {
      try {
        const isValidUTF8 = __require("utf-8-validate");
        module.exports.isValidUTF8 = function(buf) {
          return buf.length < 32 ? _isValidUTF8(buf) : isValidUTF8(buf);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/receiver.js
var require_receiver = __commonJS({
  "node_modules/ws/lib/receiver.js"(exports, module) {
    "use strict";
    var { Writable } = __require("stream");
    var PerMessageDeflate2 = require_permessage_deflate();
    var {
      BINARY_TYPES,
      EMPTY_BUFFER,
      kStatusCode,
      kWebSocket
    } = require_constants();
    var { concat, toArrayBuffer, unmask } = require_buffer_util();
    var { isValidStatusCode, isValidUTF8 } = require_validation();
    var FastBuffer = Buffer[Symbol.species];
    var GET_INFO = 0;
    var GET_PAYLOAD_LENGTH_16 = 1;
    var GET_PAYLOAD_LENGTH_64 = 2;
    var GET_MASK = 3;
    var GET_DATA = 4;
    var INFLATING = 5;
    var DEFER_EVENT = 6;
    var Receiver2 = class extends Writable {
      /**
       * Creates a Receiver instance.
       *
       * @param {Object} [options] Options object
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {String} [options.binaryType=nodebuffer] The type for binary data
       * @param {Object} [options.extensions] An object containing the negotiated
       *     extensions
       * @param {Boolean} [options.isServer=false] Specifies whether to operate in
       *     client or server mode
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       */
      constructor(options = {}) {
        super();
        this._allowSynchronousEvents = options.allowSynchronousEvents !== void 0 ? options.allowSynchronousEvents : true;
        this._binaryType = options.binaryType || BINARY_TYPES[0];
        this._extensions = options.extensions || {};
        this._isServer = !!options.isServer;
        this._maxBufferedChunks = options.maxBufferedChunks | 0;
        this._maxFragments = options.maxFragments | 0;
        this._maxPayload = options.maxPayload | 0;
        this._skipUTF8Validation = !!options.skipUTF8Validation;
        this[kWebSocket] = void 0;
        this._bufferedBytes = 0;
        this._buffers = [];
        this._headIndex = 0;
        this._compressed = false;
        this._payloadLength = 0;
        this._mask = void 0;
        this._fragmented = 0;
        this._masked = false;
        this._fin = false;
        this._opcode = 0;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._numFragments = 0;
        this._fragments = [];
        this._errored = false;
        this._loop = false;
        this._state = GET_INFO;
      }
      /**
       * Implements `Writable.prototype._write()`.
       *
       * @param {Buffer} chunk The chunk of data to write
       * @param {String} encoding The character encoding of `chunk`
       * @param {Function} cb Callback
       * @private
       */
      _write(chunk, encoding, cb) {
        if (this._errored || this._opcode === 8 && this._state === GET_INFO) {
          cb();
          return;
        }
        if (this._maxBufferedChunks > 0 && this._buffers.length >= this._maxBufferedChunks) {
          cb(
            this.createError(
              RangeError,
              "Too many buffered chunks",
              false,
              1008,
              "WS_ERR_TOO_MANY_BUFFERED_PARTS"
            )
          );
          return;
        }
        this._bufferedBytes += chunk.length;
        this._buffers.push(chunk);
        this.startLoop(cb);
      }
      /**
       * Consumes `n` bytes from the buffered data.
       *
       * @param {Number} n The number of bytes to consume
       * @return {Buffer} The consumed bytes
       * @private
       */
      consume(n) {
        this._bufferedBytes -= n;
        const head = this._buffers[this._headIndex];
        if (n === head.length) {
          this._headIndex++;
          if (!this._fin && !this._compressed && this._state === GET_DATA && head.length !== head.buffer.byteLength) {
            const dst2 = Buffer.allocUnsafeSlow(n);
            dst2.set(head);
            return dst2;
          }
          return head;
        }
        if (n < head.length) {
          this._buffers[this._headIndex] = new FastBuffer(
            head.buffer,
            head.byteOffset + n,
            head.length - n
          );
          if (!this._fin && !this._compressed && this._state === GET_DATA) {
            const dst2 = Buffer.allocUnsafeSlow(n);
            dst2.set(new Uint8Array(head.buffer, head.byteOffset, n));
            return dst2;
          }
          return new FastBuffer(head.buffer, head.byteOffset, n);
        }
        let dst;
        if (!this._fin && !this._compressed && this._state === GET_DATA) {
          dst = Buffer.allocUnsafeSlow(n);
        } else {
          dst = Buffer.allocUnsafe(n);
        }
        do {
          const buf = this._buffers[this._headIndex];
          const offset = dst.length - n;
          if (n >= buf.length) {
            dst.set(buf, offset);
            this._headIndex++;
          } else {
            dst.set(new Uint8Array(buf.buffer, buf.byteOffset, n), offset);
            this._buffers[this._headIndex] = new FastBuffer(
              buf.buffer,
              buf.byteOffset + n,
              buf.length - n
            );
          }
          n -= buf.length;
        } while (n > 0);
        return dst;
      }
      /**
       * Flushes already consumed buffers.
       *
       * @private
       */
      flushConsumedBuffers() {
        if (this._headIndex === 0) return;
        this._buffers.splice(0, this._headIndex);
        this._headIndex = 0;
      }
      /**
       * Starts the parsing loop.
       *
       * @param {Function} cb Callback
       * @private
       */
      startLoop(cb) {
        this._loop = true;
        do {
          switch (this._state) {
            case GET_INFO:
              this.getInfo(cb);
              break;
            case GET_PAYLOAD_LENGTH_16:
              this.getPayloadLength16(cb);
              break;
            case GET_PAYLOAD_LENGTH_64:
              this.getPayloadLength64(cb);
              break;
            case GET_MASK:
              this.getMask();
              break;
            case GET_DATA:
              this.getData(cb);
              break;
            case INFLATING:
            case DEFER_EVENT:
              this.flushConsumedBuffers();
              this._loop = false;
              return;
          }
        } while (this._loop);
        this.flushConsumedBuffers();
        if (!this._errored) cb();
      }
      /**
       * Reads the first two bytes of a frame.
       *
       * @param {Function} cb Callback
       * @private
       */
      getInfo(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        let buf = this._buffers[this._headIndex];
        if (buf.length > 2) {
          this._bufferedBytes -= 2;
          this._buffers[this._headIndex] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + 2,
            buf.length - 2
          );
        } else {
          buf = this.consume(2);
        }
        if ((buf[0] & 48) !== 0) {
          const error = this.createError(
            RangeError,
            "RSV2 and RSV3 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_2_3"
          );
          cb(error);
          return;
        }
        const compressed = (buf[0] & 64) === 64;
        if (compressed && !this._extensions[PerMessageDeflate2.extensionName]) {
          const error = this.createError(
            RangeError,
            "RSV1 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_1"
          );
          cb(error);
          return;
        }
        this._fin = (buf[0] & 128) === 128;
        this._opcode = buf[0] & 15;
        this._payloadLength = buf[1] & 127;
        if (this._opcode === 0) {
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (!this._fragmented) {
            const error = this.createError(
              RangeError,
              "invalid opcode 0",
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._opcode = this._fragmented;
        } else if (this._opcode === 1 || this._opcode === 2) {
          if (this._fragmented) {
            const error = this.createError(
              RangeError,
              `invalid opcode ${this._opcode}`,
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._compressed = compressed;
        } else if (this._opcode > 7 && this._opcode < 11) {
          if (!this._fin) {
            const error = this.createError(
              RangeError,
              "FIN must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_FIN"
            );
            cb(error);
            return;
          }
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (this._payloadLength > 125 || this._opcode === 8 && this._payloadLength === 1) {
            const error = this.createError(
              RangeError,
              `invalid payload length ${this._payloadLength}`,
              true,
              1002,
              "WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH"
            );
            cb(error);
            return;
          }
        } else {
          const error = this.createError(
            RangeError,
            `invalid opcode ${this._opcode}`,
            true,
            1002,
            "WS_ERR_INVALID_OPCODE"
          );
          cb(error);
          return;
        }
        if (!this._fin && !this._fragmented) this._fragmented = this._opcode;
        this._masked = (buf[1] & 128) === 128;
        if (this._isServer) {
          if (!this._masked) {
            const error = this.createError(
              RangeError,
              "MASK must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_MASK"
            );
            cb(error);
            return;
          }
        } else if (this._masked) {
          const error = this.createError(
            RangeError,
            "MASK must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_MASK"
          );
          cb(error);
          return;
        }
        if (this._payloadLength === 126) this._state = GET_PAYLOAD_LENGTH_16;
        else if (this._payloadLength === 127) this._state = GET_PAYLOAD_LENGTH_64;
        else this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+16).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength16(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        this._payloadLength = this.consume(2).readUInt16BE(0);
        this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+64).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength64(cb) {
        if (this._bufferedBytes < 8) {
          this._loop = false;
          return;
        }
        const buf = this.consume(8);
        const num = buf.readUInt32BE(0);
        if (num > Math.pow(2, 53 - 32) - 1) {
          const error = this.createError(
            RangeError,
            "Unsupported WebSocket frame: payload length > 2^53 - 1",
            false,
            1009,
            "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH"
          );
          cb(error);
          return;
        }
        this._payloadLength = num * Math.pow(2, 32) + buf.readUInt32BE(4);
        this.haveLength(cb);
      }
      /**
       * Payload length has been read.
       *
       * @param {Function} cb Callback
       * @private
       */
      haveLength(cb) {
        if (this._payloadLength && this._opcode < 8) {
          this._totalPayloadLength += this._payloadLength;
          if (this._totalPayloadLength > this._maxPayload && this._maxPayload > 0) {
            const error = this.createError(
              RangeError,
              "Max payload size exceeded",
              false,
              1009,
              "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
            );
            cb(error);
            return;
          }
        }
        if (this._masked) this._state = GET_MASK;
        else this._state = GET_DATA;
      }
      /**
       * Reads mask bytes.
       *
       * @private
       */
      getMask() {
        if (this._bufferedBytes < 4) {
          this._loop = false;
          return;
        }
        this._mask = this.consume(4);
        this._state = GET_DATA;
      }
      /**
       * Reads data bytes.
       *
       * @param {Function} cb Callback
       * @private
       */
      getData(cb) {
        let data = EMPTY_BUFFER;
        if (this._payloadLength) {
          if (this._bufferedBytes < this._payloadLength) {
            this._loop = false;
            return;
          }
          data = this.consume(this._payloadLength);
          if (this._masked && (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) {
            unmask(data, this._mask);
          }
        }
        this._mask = void 0;
        if (this._opcode > 7) {
          this.controlMessage(data, cb);
          return;
        }
        if (this._maxFragments > 0 && ++this._numFragments > this._maxFragments) {
          const error = this.createError(
            RangeError,
            "Too many message fragments",
            false,
            1008,
            "WS_ERR_TOO_MANY_BUFFERED_PARTS"
          );
          cb(error);
          return;
        }
        if (this._compressed) {
          this._state = INFLATING;
          this.decompress(data, cb);
          return;
        }
        if (data.length) {
          this._messageLength = this._totalPayloadLength;
          this._fragments.push(data);
        }
        this.dataMessage(cb);
      }
      /**
       * Decompresses data.
       *
       * @param {Buffer} data Compressed data
       * @param {Function} cb Callback
       * @private
       */
      decompress(data, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        perMessageDeflate.decompress(data, this._fin, (err, buf) => {
          if (err) return cb(err);
          if (buf.length) {
            this._messageLength += buf.length;
            if (this._messageLength > this._maxPayload && this._maxPayload > 0) {
              const error = this.createError(
                RangeError,
                "Max payload size exceeded",
                false,
                1009,
                "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
              );
              cb(error);
              return;
            }
            this._fragments.push(buf);
          }
          this.dataMessage(cb);
          if (this._state === GET_INFO) this.startLoop(cb);
        });
      }
      /**
       * Handles a data message.
       *
       * @param {Function} cb Callback
       * @private
       */
      dataMessage(cb) {
        if (!this._fin) {
          this._state = GET_INFO;
          return;
        }
        const messageLength = this._messageLength;
        const fragments = this._fragments;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._fragmented = 0;
        this._numFragments = 0;
        this._fragments = [];
        if (this._opcode === 2) {
          let data;
          if (this._binaryType === "nodebuffer") {
            data = concat(fragments, messageLength);
          } else if (this._binaryType === "arraybuffer") {
            data = toArrayBuffer(concat(fragments, messageLength));
          } else if (this._binaryType === "blob") {
            data = new Blob(fragments);
          } else {
            data = fragments;
          }
          if (this._allowSynchronousEvents) {
            this.emit("message", data, true);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", data, true);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        } else {
          const buf = concat(fragments, messageLength);
          if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
            const error = this.createError(
              Error,
              "invalid UTF-8 sequence",
              true,
              1007,
              "WS_ERR_INVALID_UTF8"
            );
            cb(error);
            return;
          }
          if (this._state === INFLATING || this._allowSynchronousEvents) {
            this.emit("message", buf, false);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", buf, false);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        }
      }
      /**
       * Handles a control message.
       *
       * @param {Buffer} data Data to handle
       * @return {(Error|RangeError|undefined)} A possible error
       * @private
       */
      controlMessage(data, cb) {
        if (this._opcode === 8) {
          if (data.length === 0) {
            this._loop = false;
            this.emit("conclude", 1005, EMPTY_BUFFER);
            this.end();
          } else {
            const code2 = data.readUInt16BE(0);
            if (!isValidStatusCode(code2)) {
              const error = this.createError(
                RangeError,
                `invalid status code ${code2}`,
                true,
                1002,
                "WS_ERR_INVALID_CLOSE_CODE"
              );
              cb(error);
              return;
            }
            const buf = new FastBuffer(
              data.buffer,
              data.byteOffset + 2,
              data.length - 2
            );
            if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
              const error = this.createError(
                Error,
                "invalid UTF-8 sequence",
                true,
                1007,
                "WS_ERR_INVALID_UTF8"
              );
              cb(error);
              return;
            }
            this._loop = false;
            this.emit("conclude", code2, buf);
            this.end();
          }
          this._state = GET_INFO;
          return;
        }
        if (this._allowSynchronousEvents) {
          this.emit(this._opcode === 9 ? "ping" : "pong", data);
          this._state = GET_INFO;
        } else {
          this._state = DEFER_EVENT;
          setImmediate(() => {
            this.emit(this._opcode === 9 ? "ping" : "pong", data);
            this._state = GET_INFO;
            this.startLoop(cb);
          });
        }
      }
      /**
       * Builds an error object.
       *
       * @param {function(new:Error|RangeError)} ErrorCtor The error constructor
       * @param {String} message The error message
       * @param {Boolean} prefix Specifies whether or not to add a default prefix to
       *     `message`
       * @param {Number} statusCode The status code
       * @param {String} errorCode The exposed error code
       * @return {(Error|RangeError)} The error
       * @private
       */
      createError(ErrorCtor, message, prefix, statusCode, errorCode) {
        this._loop = false;
        this._errored = true;
        const err = new ErrorCtor(
          prefix ? `Invalid WebSocket frame: ${message}` : message
        );
        Error.captureStackTrace(err, this.createError);
        err.code = errorCode;
        err[kStatusCode] = statusCode;
        return err;
      }
    };
    module.exports = Receiver2;
  }
});

// node_modules/ws/lib/sender.js
var require_sender = __commonJS({
  "node_modules/ws/lib/sender.js"(exports, module) {
    "use strict";
    var { Duplex } = __require("stream");
    var { randomFillSync } = __require("crypto");
    var {
      types: { isUint8Array }
    } = __require("util");
    var PerMessageDeflate2 = require_permessage_deflate();
    var { EMPTY_BUFFER, kWebSocket, NOOP } = require_constants();
    var { isBlob, isValidStatusCode } = require_validation();
    var { mask: applyMask, toBuffer } = require_buffer_util();
    var kByteLength = /* @__PURE__ */ Symbol("kByteLength");
    var maskBuffer = Buffer.alloc(4);
    var RANDOM_POOL_SIZE = 8 * 1024;
    var randomPool;
    var randomPoolPointer = RANDOM_POOL_SIZE;
    var DEFAULT = 0;
    var DEFLATING = 1;
    var GET_BLOB_DATA = 2;
    var Sender2 = class _Sender {
      /**
       * Creates a Sender instance.
       *
       * @param {Duplex} socket The connection socket
       * @param {Object} [extensions] An object containing the negotiated extensions
       * @param {Function} [generateMask] The function used to generate the masking
       *     key
       */
      constructor(socket, extensions, generateMask) {
        this._extensions = extensions || {};
        if (generateMask) {
          this._generateMask = generateMask;
          this._maskBuffer = Buffer.alloc(4);
        }
        this._socket = socket;
        this._firstFragment = true;
        this._compress = false;
        this._bufferedBytes = 0;
        this._queue = [];
        this._state = DEFAULT;
        this.onerror = NOOP;
        this[kWebSocket] = void 0;
      }
      /**
       * Frames a piece of data according to the HyBi WebSocket protocol.
       *
       * @param {(Buffer|String)} data The data to frame
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @return {(Buffer|String)[]} The framed data
       * @public
       */
      static frame(data, options) {
        let mask;
        let merge = false;
        let offset = 2;
        let skipMasking = false;
        if (options.mask) {
          mask = options.maskBuffer || maskBuffer;
          if (options.generateMask) {
            options.generateMask(mask);
          } else {
            if (randomPoolPointer === RANDOM_POOL_SIZE) {
              if (randomPool === void 0) {
                randomPool = Buffer.alloc(RANDOM_POOL_SIZE);
              }
              randomFillSync(randomPool, 0, RANDOM_POOL_SIZE);
              randomPoolPointer = 0;
            }
            mask[0] = randomPool[randomPoolPointer++];
            mask[1] = randomPool[randomPoolPointer++];
            mask[2] = randomPool[randomPoolPointer++];
            mask[3] = randomPool[randomPoolPointer++];
          }
          skipMasking = (mask[0] | mask[1] | mask[2] | mask[3]) === 0;
          offset = 6;
        }
        let dataLength;
        if (typeof data === "string") {
          if ((!options.mask || skipMasking) && options[kByteLength] !== void 0) {
            dataLength = options[kByteLength];
          } else {
            data = Buffer.from(data);
            dataLength = data.length;
          }
        } else {
          dataLength = data.length;
          merge = options.mask && options.readOnly && !skipMasking;
        }
        let payloadLength = dataLength;
        if (dataLength >= 65536) {
          offset += 8;
          payloadLength = 127;
        } else if (dataLength > 125) {
          offset += 2;
          payloadLength = 126;
        }
        const target = Buffer.allocUnsafe(merge ? dataLength + offset : offset);
        target[0] = options.fin ? options.opcode | 128 : options.opcode;
        if (options.rsv1) target[0] |= 64;
        target[1] = payloadLength;
        if (payloadLength === 126) {
          target.writeUInt16BE(dataLength, 2);
        } else if (payloadLength === 127) {
          target[2] = target[3] = 0;
          target.writeUIntBE(dataLength, 4, 6);
        }
        if (!options.mask) {
          return dataLength ? [target, data] : [target];
        }
        target[1] |= 128;
        target[offset - 4] = mask[0];
        target[offset - 3] = mask[1];
        target[offset - 2] = mask[2];
        target[offset - 1] = mask[3];
        if (!dataLength) return [target];
        if (skipMasking) return [target, data];
        if (merge) {
          applyMask(data, mask, target, offset, dataLength);
          return [target];
        }
        applyMask(data, mask, data, 0, dataLength);
        return [target, data];
      }
      /**
       * Sends a close message to the other peer.
       *
       * @param {Number} [code] The status code component of the body
       * @param {(String|Buffer)} [data] The message component of the body
       * @param {Boolean} [mask=false] Specifies whether or not to mask the message
       * @param {Function} [cb] Callback
       * @public
       */
      close(code2, data, mask, cb) {
        let buf;
        if (code2 === void 0) {
          buf = EMPTY_BUFFER;
        } else if (typeof code2 !== "number" || !isValidStatusCode(code2)) {
          throw new TypeError("First argument must be a valid error code number");
        } else if (data === void 0 || !data.length) {
          buf = Buffer.allocUnsafe(2);
          buf.writeUInt16BE(code2, 0);
        } else {
          const length = Buffer.byteLength(data);
          if (length > 123) {
            throw new RangeError("The message must not be greater than 123 bytes");
          }
          buf = Buffer.allocUnsafe(2 + length);
          buf.writeUInt16BE(code2, 0);
          if (typeof data === "string") {
            buf.write(data, 2);
          } else if (isUint8Array(data)) {
            buf.set(data, 2);
          } else {
            throw new TypeError("Second argument must be a string or a Uint8Array");
          }
        }
        const options = {
          [kByteLength]: buf.length,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 8,
          readOnly: false,
          rsv1: false
        };
        if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, buf, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(buf, options), cb);
        }
      }
      /**
       * Sends a ping message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      ping(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 9,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a pong message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      pong(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 10,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a data message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Object} options Options object
       * @param {Boolean} [options.binary=false] Specifies whether `data` is binary
       *     or text
       * @param {Boolean} [options.compress=false] Specifies whether or not to
       *     compress `data`
       * @param {Boolean} [options.fin=false] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Function} [cb] Callback
       * @public
       */
      send(data, options, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        let opcode = options.binary ? 2 : 1;
        let rsv1 = options.compress;
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (this._firstFragment) {
          this._firstFragment = false;
          if (rsv1 && perMessageDeflate && perMessageDeflate.params[perMessageDeflate._isServer ? "server_no_context_takeover" : "client_no_context_takeover"]) {
            rsv1 = byteLength >= perMessageDeflate._threshold;
          }
          this._compress = rsv1;
        } else {
          rsv1 = false;
          opcode = 0;
        }
        if (options.fin) this._firstFragment = true;
        const opts = {
          [kByteLength]: byteLength,
          fin: options.fin,
          generateMask: this._generateMask,
          mask: options.mask,
          maskBuffer: this._maskBuffer,
          opcode,
          readOnly,
          rsv1
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, this._compress, opts, cb]);
          } else {
            this.getBlobData(data, this._compress, opts, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, this._compress, opts, cb]);
        } else {
          this.dispatch(data, this._compress, opts, cb);
        }
      }
      /**
       * Gets the contents of a blob as binary data.
       *
       * @param {Blob} blob The blob
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     the data
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      getBlobData(blob, compress, options, cb) {
        this._bufferedBytes += options[kByteLength];
        this._state = GET_BLOB_DATA;
        blob.arrayBuffer().then((arrayBuffer) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while the blob was being read"
            );
            process.nextTick(callCallbacks, this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          const data = toBuffer(arrayBuffer);
          if (!compress) {
            this._state = DEFAULT;
            this.sendFrame(_Sender.frame(data, options), cb);
            this.dequeue();
          } else {
            this.dispatch(data, compress, options, cb);
          }
        }).catch((err) => {
          process.nextTick(onError, this, err, cb);
        });
      }
      /**
       * Dispatches a message.
       *
       * @param {(Buffer|String)} data The message to send
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     `data`
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      dispatch(data, compress, options, cb) {
        if (!compress) {
          this.sendFrame(_Sender.frame(data, options), cb);
          return;
        }
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        this._bufferedBytes += options[kByteLength];
        this._state = DEFLATING;
        perMessageDeflate.compress(data, options.fin, (_, buf) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while data was being compressed"
            );
            callCallbacks(this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          this._state = DEFAULT;
          options.readOnly = false;
          this.sendFrame(_Sender.frame(buf, options), cb);
          this.dequeue();
        });
      }
      /**
       * Executes queued send operations.
       *
       * @private
       */
      dequeue() {
        while (this._state === DEFAULT && this._queue.length) {
          const params = this._queue.shift();
          this._bufferedBytes -= params[3][kByteLength];
          Reflect.apply(params[0], this, params.slice(1));
        }
      }
      /**
       * Enqueues a send operation.
       *
       * @param {Array} params Send operation parameters.
       * @private
       */
      enqueue(params) {
        this._bufferedBytes += params[3][kByteLength];
        this._queue.push(params);
      }
      /**
       * Sends a frame.
       *
       * @param {(Buffer | String)[]} list The frame to send
       * @param {Function} [cb] Callback
       * @private
       */
      sendFrame(list2, cb) {
        if (list2.length === 2) {
          this._socket.cork();
          this._socket.write(list2[0]);
          this._socket.write(list2[1], cb);
          this._socket.uncork();
        } else {
          this._socket.write(list2[0], cb);
        }
      }
    };
    module.exports = Sender2;
    function callCallbacks(sender, err, cb) {
      if (typeof cb === "function") cb(err);
      for (let i = 0; i < sender._queue.length; i++) {
        const params = sender._queue[i];
        const callback = params[params.length - 1];
        if (typeof callback === "function") callback(err);
      }
    }
    function onError(sender, err, cb) {
      callCallbacks(sender, err, cb);
      sender.onerror(err);
    }
  }
});

// node_modules/ws/lib/event-target.js
var require_event_target = __commonJS({
  "node_modules/ws/lib/event-target.js"(exports, module) {
    "use strict";
    var { kForOnEventAttribute, kListener } = require_constants();
    var kCode = /* @__PURE__ */ Symbol("kCode");
    var kData = /* @__PURE__ */ Symbol("kData");
    var kError = /* @__PURE__ */ Symbol("kError");
    var kMessage = /* @__PURE__ */ Symbol("kMessage");
    var kReason = /* @__PURE__ */ Symbol("kReason");
    var kTarget = /* @__PURE__ */ Symbol("kTarget");
    var kType = /* @__PURE__ */ Symbol("kType");
    var kWasClean = /* @__PURE__ */ Symbol("kWasClean");
    var Event = class {
      /**
       * Create a new `Event`.
       *
       * @param {String} type The name of the event
       * @throws {TypeError} If the `type` argument is not specified
       */
      constructor(type) {
        this[kTarget] = null;
        this[kType] = type;
      }
      /**
       * @type {*}
       */
      get target() {
        return this[kTarget];
      }
      /**
       * @type {String}
       */
      get type() {
        return this[kType];
      }
    };
    Object.defineProperty(Event.prototype, "target", { enumerable: true });
    Object.defineProperty(Event.prototype, "type", { enumerable: true });
    var CloseEvent = class extends Event {
      /**
       * Create a new `CloseEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {Number} [options.code=0] The status code explaining why the
       *     connection was closed
       * @param {String} [options.reason=''] A human-readable string explaining why
       *     the connection was closed
       * @param {Boolean} [options.wasClean=false] Indicates whether or not the
       *     connection was cleanly closed
       */
      constructor(type, options = {}) {
        super(type);
        this[kCode] = options.code === void 0 ? 0 : options.code;
        this[kReason] = options.reason === void 0 ? "" : options.reason;
        this[kWasClean] = options.wasClean === void 0 ? false : options.wasClean;
      }
      /**
       * @type {Number}
       */
      get code() {
        return this[kCode];
      }
      /**
       * @type {String}
       */
      get reason() {
        return this[kReason];
      }
      /**
       * @type {Boolean}
       */
      get wasClean() {
        return this[kWasClean];
      }
    };
    Object.defineProperty(CloseEvent.prototype, "code", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "reason", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "wasClean", { enumerable: true });
    var ErrorEvent = class extends Event {
      /**
       * Create a new `ErrorEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.error=null] The error that generated this event
       * @param {String} [options.message=''] The error message
       */
      constructor(type, options = {}) {
        super(type);
        this[kError] = options.error === void 0 ? null : options.error;
        this[kMessage] = options.message === void 0 ? "" : options.message;
      }
      /**
       * @type {*}
       */
      get error() {
        return this[kError];
      }
      /**
       * @type {String}
       */
      get message() {
        return this[kMessage];
      }
    };
    Object.defineProperty(ErrorEvent.prototype, "error", { enumerable: true });
    Object.defineProperty(ErrorEvent.prototype, "message", { enumerable: true });
    var MessageEvent = class extends Event {
      /**
       * Create a new `MessageEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.data=null] The message content
       */
      constructor(type, options = {}) {
        super(type);
        this[kData] = options.data === void 0 ? null : options.data;
      }
      /**
       * @type {*}
       */
      get data() {
        return this[kData];
      }
    };
    Object.defineProperty(MessageEvent.prototype, "data", { enumerable: true });
    var EventTarget = {
      /**
       * Register an event listener.
       *
       * @param {String} type A string representing the event type to listen for
       * @param {(Function|Object)} handler The listener to add
       * @param {Object} [options] An options object specifies characteristics about
       *     the event listener
       * @param {Boolean} [options.once=false] A `Boolean` indicating that the
       *     listener should be invoked at most once after being added. If `true`,
       *     the listener would be automatically removed when invoked.
       * @public
       */
      addEventListener(type, handler, options = {}) {
        for (const listener of this.listeners(type)) {
          if (!options[kForOnEventAttribute] && listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            return;
          }
        }
        let wrapper;
        if (type === "message") {
          wrapper = function onMessage(data, isBinary) {
            const event = new MessageEvent("message", {
              data: isBinary ? data : data.toString()
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "close") {
          wrapper = function onClose(code2, message) {
            const event = new CloseEvent("close", {
              code: code2,
              reason: message.toString(),
              wasClean: this._closeFrameReceived && this._closeFrameSent
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "error") {
          wrapper = function onError(error) {
            const event = new ErrorEvent("error", {
              error,
              message: error.message
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "open") {
          wrapper = function onOpen() {
            const event = new Event("open");
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else {
          return;
        }
        wrapper[kForOnEventAttribute] = !!options[kForOnEventAttribute];
        wrapper[kListener] = handler;
        if (options.once) {
          this.once(type, wrapper);
        } else {
          this.on(type, wrapper);
        }
      },
      /**
       * Remove an event listener.
       *
       * @param {String} type A string representing the event type to remove
       * @param {(Function|Object)} handler The listener to remove
       * @public
       */
      removeEventListener(type, handler) {
        for (const listener of this.listeners(type)) {
          if (listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            this.removeListener(type, listener);
            break;
          }
        }
      }
    };
    module.exports = {
      CloseEvent,
      ErrorEvent,
      Event,
      EventTarget,
      MessageEvent
    };
    function callListener(listener, thisArg, event) {
      if (typeof listener === "object" && listener.handleEvent) {
        listener.handleEvent.call(listener, event);
      } else {
        listener.call(thisArg, event);
      }
    }
  }
});

// node_modules/ws/lib/extension.js
var require_extension = __commonJS({
  "node_modules/ws/lib/extension.js"(exports, module) {
    "use strict";
    var { tokenChars } = require_validation();
    function push(dest, name, elem) {
      if (dest[name] === void 0) dest[name] = [elem];
      else dest[name].push(elem);
    }
    function parse(header) {
      const offers = /* @__PURE__ */ Object.create(null);
      let params = /* @__PURE__ */ Object.create(null);
      let mustUnescape = false;
      let isEscaping = false;
      let inQuotes = false;
      let extensionName;
      let paramName;
      let start = -1;
      let code2 = -1;
      let end = -1;
      let i = 0;
      for (; i < header.length; i++) {
        code2 = header.charCodeAt(i);
        if (extensionName === void 0) {
          if (end === -1 && tokenChars[code2] === 1) {
            if (start === -1) start = i;
          } else if (i !== 0 && (code2 === 32 || code2 === 9)) {
            if (end === -1 && start !== -1) end = i;
          } else if (code2 === 59 || code2 === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            const name = header.slice(start, end);
            if (code2 === 44) {
              push(offers, name, params);
              params = /* @__PURE__ */ Object.create(null);
            } else {
              extensionName = name;
            }
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else if (paramName === void 0) {
          if (end === -1 && tokenChars[code2] === 1) {
            if (start === -1) start = i;
          } else if (code2 === 32 || code2 === 9) {
            if (end === -1 && start !== -1) end = i;
          } else if (code2 === 59 || code2 === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            push(params, header.slice(start, end), true);
            if (code2 === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            start = end = -1;
          } else if (code2 === 61 && start !== -1 && end === -1) {
            paramName = header.slice(start, i);
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else {
          if (isEscaping) {
            if (tokenChars[code2] !== 1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (start === -1) start = i;
            else if (!mustUnescape) mustUnescape = true;
            isEscaping = false;
          } else if (inQuotes) {
            if (tokenChars[code2] === 1) {
              if (start === -1) start = i;
            } else if (code2 === 34 && start !== -1) {
              inQuotes = false;
              end = i;
            } else if (code2 === 92) {
              isEscaping = true;
            } else {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
          } else if (code2 === 34 && header.charCodeAt(i - 1) === 61) {
            inQuotes = true;
          } else if (end === -1 && tokenChars[code2] === 1) {
            if (start === -1) start = i;
          } else if (start !== -1 && (code2 === 32 || code2 === 9)) {
            if (end === -1) end = i;
          } else if (code2 === 59 || code2 === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            let value = header.slice(start, end);
            if (mustUnescape) {
              value = value.replace(/\\/g, "");
              mustUnescape = false;
            }
            push(params, paramName, value);
            if (code2 === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            paramName = void 0;
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        }
      }
      if (start === -1 || inQuotes || code2 === 32 || code2 === 9) {
        throw new SyntaxError("Unexpected end of input");
      }
      if (end === -1) end = i;
      const token = header.slice(start, end);
      if (extensionName === void 0) {
        push(offers, token, params);
      } else {
        if (paramName === void 0) {
          push(params, token, true);
        } else if (mustUnescape) {
          push(params, paramName, token.replace(/\\/g, ""));
        } else {
          push(params, paramName, token);
        }
        push(offers, extensionName, params);
      }
      return offers;
    }
    function format(extensions) {
      return Object.keys(extensions).map((extension2) => {
        let configurations = extensions[extension2];
        if (!Array.isArray(configurations)) configurations = [configurations];
        return configurations.map((params) => {
          return [extension2].concat(
            Object.keys(params).map((k) => {
              let values = params[k];
              if (!Array.isArray(values)) values = [values];
              return values.map((v) => v === true ? k : `${k}=${v}`).join("; ");
            })
          ).join("; ");
        }).join(", ");
      }).join(", ");
    }
    module.exports = { format, parse };
  }
});

// node_modules/ws/lib/websocket.js
var require_websocket = __commonJS({
  "node_modules/ws/lib/websocket.js"(exports, module) {
    "use strict";
    var EventEmitter = __require("events");
    var https = __require("https");
    var http = __require("http");
    var net = __require("net");
    var querystring = __require("querystring");
    var tls = __require("tls");
    var { randomBytes: randomBytes2, createHash: createHash3 } = __require("crypto");
    var { Duplex, Readable } = __require("stream");
    var { URL: URL2 } = __require("url");
    var PerMessageDeflate2 = require_permessage_deflate();
    var Receiver2 = require_receiver();
    var Sender2 = require_sender();
    var { isBlob } = require_validation();
    var {
      BINARY_TYPES,
      CLOSE_TIMEOUT,
      EMPTY_BUFFER,
      GUID,
      kForOnEventAttribute,
      kListener,
      kStatusCode,
      kWebSocket,
      NOOP
    } = require_constants();
    var {
      EventTarget: { addEventListener, removeEventListener }
    } = require_event_target();
    var { format, parse } = require_extension();
    var { toBuffer } = require_buffer_util();
    var kAborted = /* @__PURE__ */ Symbol("kAborted");
    var protocolVersions = [8, 13];
    var readyStates = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
    var subprotocolRegex = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;
    var WebSocket2 = class _WebSocket extends EventEmitter {
      /**
       * Create a new `WebSocket`.
       *
       * @param {(String|URL)} address The URL to which to connect
       * @param {(String|String[])} [protocols] The subprotocols
       * @param {Object} [options] Connection options
       */
      constructor(address2, protocols, options) {
        super();
        this._binaryType = BINARY_TYPES[0];
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._closeMessage = EMPTY_BUFFER;
        this._closeTimer = null;
        this._errorEmitted = false;
        this._extensions = {};
        this._paused = false;
        this._protocol = "";
        this._readyState = _WebSocket.CONNECTING;
        this._receiver = null;
        this._sender = null;
        this._socket = null;
        if (address2 !== null) {
          this._bufferedAmount = 0;
          this._isServer = false;
          this._redirects = 0;
          if (protocols === void 0) {
            if (!options || options.protocols === void 0) {
              protocols = [];
            } else if (Array.isArray(options.protocols)) {
              protocols = options.protocols;
            } else {
              protocols = [options.protocols];
            }
          } else if (!Array.isArray(protocols)) {
            if (typeof protocols === "object" && protocols !== null) {
              options = protocols;
              if (options.protocols === void 0) {
                protocols = [];
              } else if (Array.isArray(options.protocols)) {
                protocols = options.protocols;
              } else {
                protocols = [options.protocols];
              }
            } else {
              protocols = [protocols];
            }
          }
          options = initAsClient(this, address2, protocols, options);
        } else {
          this._isServer = true;
        }
        if (options.autoPong) {
          this._autoPong = true;
          this._autoPongComplete = () => autoPongComplete(this);
          this._pendingAutoPongs = 0;
          this._maxPendingAutoPongs = options.maxPendingAutoPongs | 0;
        }
        this._closeTimeout = options.closeTimeout;
      }
      /**
       * For historical reasons, the custom "nodebuffer" type is used by the default
       * instead of "blob".
       *
       * @type {String}
       */
      get binaryType() {
        return this._binaryType;
      }
      set binaryType(type) {
        if (!BINARY_TYPES.includes(type)) return;
        this._binaryType = type;
        if (this._receiver) this._receiver._binaryType = type;
      }
      /**
       * @type {Number}
       */
      get bufferedAmount() {
        if (!this._socket) return this._bufferedAmount;
        return this._socket._writableState.length + this._sender._bufferedBytes;
      }
      /**
       * @type {String}
       */
      get extensions() {
        return Object.keys(this._extensions).join();
      }
      /**
       * @type {Boolean}
       */
      get isPaused() {
        return this._paused;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onclose() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onerror() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onopen() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onmessage() {
        return null;
      }
      /**
       * @type {String}
       */
      get protocol() {
        return this._protocol;
      }
      /**
       * @type {Number}
       */
      get readyState() {
        return this._readyState;
      }
      /**
       * @type {String}
       */
      get url() {
        return this._url;
      }
      /**
       * Set up the socket and the internal resources.
       *
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Object} options Options object
       * @param {Boolean} [options.allowSynchronousEvents=false] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message size
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @private
       */
      setSocket(socket, head, options) {
        const receiver = new Receiver2({
          allowSynchronousEvents: options.allowSynchronousEvents,
          binaryType: this.binaryType,
          extensions: this._extensions,
          isServer: this._isServer,
          maxBufferedChunks: options.maxBufferedChunks,
          maxFragments: options.maxFragments,
          maxPayload: options.maxPayload,
          skipUTF8Validation: options.skipUTF8Validation
        });
        const sender = new Sender2(socket, this._extensions, options.generateMask);
        this._receiver = receiver;
        this._sender = sender;
        this._socket = socket;
        receiver[kWebSocket] = this;
        sender[kWebSocket] = this;
        socket[kWebSocket] = this;
        receiver.on("conclude", receiverOnConclude);
        receiver.on("drain", receiverOnDrain);
        receiver.on("error", receiverOnError);
        receiver.on("message", receiverOnMessage);
        receiver.on("ping", receiverOnPing);
        receiver.on("pong", receiverOnPong);
        sender.onerror = senderOnError;
        if (socket.setTimeout) socket.setTimeout(0);
        if (socket.setNoDelay) socket.setNoDelay();
        if (head.length > 0) socket.unshift(head);
        socket.on("close", socketOnClose);
        socket.on("data", socketOnData);
        socket.on("end", socketOnEnd);
        socket.on("error", socketOnError);
        this._readyState = _WebSocket.OPEN;
        this.emit("open");
      }
      /**
       * Emit the `'close'` event.
       *
       * @private
       */
      emitClose() {
        if (!this._socket) {
          this._readyState = _WebSocket.CLOSED;
          this.emit("close", this._closeCode, this._closeMessage);
          return;
        }
        if (this._extensions[PerMessageDeflate2.extensionName]) {
          this._extensions[PerMessageDeflate2.extensionName].cleanup();
        }
        this._receiver.removeAllListeners();
        this._readyState = _WebSocket.CLOSED;
        this.emit("close", this._closeCode, this._closeMessage);
      }
      /**
       * Start a closing handshake.
       *
       *          +----------+   +-----------+   +----------+
       *     - - -|ws.close()|-->|close frame|-->|ws.close()|- - -
       *    |     +----------+   +-----------+   +----------+     |
       *          +----------+   +-----------+         |
       * CLOSING  |ws.close()|<--|close frame|<--+-----+       CLOSING
       *          +----------+   +-----------+   |
       *    |           |                        |   +---+        |
       *                +------------------------+-->|fin| - - - -
       *    |         +---+                      |   +---+
       *     - - - - -|fin|<---------------------+
       *              +---+
       *
       * @param {Number} [code] Status code explaining why the connection is closing
       * @param {(String|Buffer)} [data] The reason why the connection is
       *     closing
       * @public
       */
      close(code2, data) {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this.readyState === _WebSocket.CLOSING) {
          if (this._closeFrameSent && (this._closeFrameReceived || this._receiver._writableState.errorEmitted)) {
            this._socket.end();
          }
          return;
        }
        this._sender.close(code2, data, !this._isServer, (err) => {
          if (err) return;
          this._closeFrameSent = true;
          if (this._closeFrameReceived || this._receiver._writableState.errorEmitted) {
            this._socket.end();
          }
        });
        this._readyState = _WebSocket.CLOSING;
        setCloseTimer(this);
      }
      /**
       * Pause the socket.
       *
       * @public
       */
      pause() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = true;
        this._socket.pause();
      }
      /**
       * Send a ping.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the ping is sent
       * @public
       */
      ping(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.ping(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Send a pong.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the pong is sent
       * @public
       */
      pong(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.pong(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Resume the socket.
       *
       * @public
       */
      resume() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = false;
        if (!this._receiver._writableState.needDrain) this._socket.resume();
      }
      /**
       * Send a data message.
       *
       * @param {*} data The message to send
       * @param {Object} [options] Options object
       * @param {Boolean} [options.binary] Specifies whether `data` is binary or
       *     text
       * @param {Boolean} [options.compress] Specifies whether or not to compress
       *     `data`
       * @param {Boolean} [options.fin=true] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when data is written out
       * @public
       */
      send(data, options, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        const opts = {
          binary: typeof data !== "string",
          mask: !this._isServer,
          compress: true,
          fin: true,
          ...options
        };
        if (!this._extensions[PerMessageDeflate2.extensionName]) {
          opts.compress = false;
        }
        this._sender.send(data || EMPTY_BUFFER, opts, cb);
      }
      /**
       * Forcibly close the connection.
       *
       * @public
       */
      terminate() {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this._socket) {
          this._readyState = _WebSocket.CLOSING;
          this._socket.destroy();
        }
      }
    };
    Object.defineProperty(WebSocket2, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2.prototype, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2.prototype, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    [
      "binaryType",
      "bufferedAmount",
      "extensions",
      "isPaused",
      "protocol",
      "readyState",
      "url"
    ].forEach((property) => {
      Object.defineProperty(WebSocket2.prototype, property, { enumerable: true });
    });
    ["open", "error", "close", "message"].forEach((method) => {
      Object.defineProperty(WebSocket2.prototype, `on${method}`, {
        enumerable: true,
        get() {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) return listener[kListener];
          }
          return null;
        },
        set(handler) {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) {
              this.removeListener(method, listener);
              break;
            }
          }
          if (typeof handler !== "function") return;
          this.addEventListener(method, handler, {
            [kForOnEventAttribute]: true
          });
        }
      });
    });
    WebSocket2.prototype.addEventListener = addEventListener;
    WebSocket2.prototype.removeEventListener = removeEventListener;
    module.exports = WebSocket2;
    function initAsClient(websocket, address2, protocols, options) {
      const opts = {
        allowSynchronousEvents: true,
        autoPong: true,
        closeTimeout: CLOSE_TIMEOUT,
        protocolVersion: protocolVersions[1],
        maxBufferedChunks: 256 * 1024,
        maxFragments: 16 * 1024,
        maxPayload: 100 * 1024 * 1024,
        maxPendingAutoPongs: 60,
        skipUTF8Validation: false,
        perMessageDeflate: true,
        followRedirects: false,
        maxRedirects: 10,
        ...options,
        socketPath: void 0,
        hostname: void 0,
        protocol: void 0,
        protocols: void 0,
        timeout: void 0,
        method: "GET",
        host: void 0,
        path: void 0,
        port: void 0
      };
      if (!protocolVersions.includes(opts.protocolVersion)) {
        throw new RangeError(
          `Unsupported protocol version: ${opts.protocolVersion} (supported versions: ${protocolVersions.join(", ")})`
        );
      }
      let parsedUrl;
      if (address2 instanceof URL2) {
        parsedUrl = address2;
      } else {
        try {
          parsedUrl = new URL2(address2);
        } catch {
          throw new SyntaxError(`Invalid URL: ${address2}`);
        }
      }
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        parsedUrl = new URL2(parsedUrl);
        parsedUrl.protocol = parsedUrl.protocol === "http:" ? "ws:" : "wss:";
      }
      websocket._url = parsedUrl.href;
      const isSecure = parsedUrl.protocol === "wss:";
      const isIpcUrl = parsedUrl.protocol === "ws+unix:";
      let invalidUrlMessage;
      if (parsedUrl.protocol !== "ws:" && !isSecure && !isIpcUrl) {
        invalidUrlMessage = `The URL's protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"`;
      } else if (isIpcUrl && !parsedUrl.pathname) {
        invalidUrlMessage = "The URL's pathname is empty";
      } else if (parsedUrl.hash) {
        invalidUrlMessage = "The URL contains a fragment identifier";
      }
      if (invalidUrlMessage) {
        const err = new SyntaxError(invalidUrlMessage);
        if (websocket._redirects === 0) {
          throw err;
        } else {
          emitErrorAndClose(websocket, err);
          return;
        }
      }
      const defaultPort = isSecure ? 443 : 80;
      const key2 = randomBytes2(16).toString("base64");
      const request = isSecure ? https.request : http.request;
      const protocolSet = /* @__PURE__ */ new Set();
      let perMessageDeflate;
      opts.createConnection = opts.createConnection || (isSecure ? tlsConnect : netConnect);
      opts.defaultPort = opts.defaultPort || defaultPort;
      opts.port = parsedUrl.port || defaultPort;
      opts.host = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
      opts.headers = {
        ...opts.headers,
        "Sec-WebSocket-Version": opts.protocolVersion,
        "Sec-WebSocket-Key": key2,
        Connection: "Upgrade",
        Upgrade: "websocket"
      };
      opts.path = parsedUrl.pathname + parsedUrl.search;
      opts.timeout = opts.handshakeTimeout;
      if (opts.perMessageDeflate) {
        perMessageDeflate = new PerMessageDeflate2({
          ...opts.perMessageDeflate,
          isServer: false,
          maxPayload: opts.maxPayload
        });
        opts.headers["Sec-WebSocket-Extensions"] = format({
          [PerMessageDeflate2.extensionName]: perMessageDeflate.offer()
        });
      }
      if (protocols.length) {
        for (const protocol of protocols) {
          if (typeof protocol !== "string" || !subprotocolRegex.test(protocol) || protocolSet.has(protocol)) {
            throw new SyntaxError(
              "An invalid or duplicated subprotocol was specified"
            );
          }
          protocolSet.add(protocol);
        }
        opts.headers["Sec-WebSocket-Protocol"] = protocols.join(",");
      }
      if (opts.origin) {
        if (opts.protocolVersion < 13) {
          opts.headers["Sec-WebSocket-Origin"] = opts.origin;
        } else {
          opts.headers.Origin = opts.origin;
        }
      }
      if (parsedUrl.username || parsedUrl.password) {
        const username = querystring.unescape(parsedUrl.username);
        const password = querystring.unescape(parsedUrl.password);
        opts.auth = `${username}:${password}`;
      }
      if (isIpcUrl) {
        const i = opts.path.indexOf(":");
        if (i === -1) {
          opts.socketPath = opts.path;
          opts.path = "";
        } else {
          opts.socketPath = opts.path.slice(0, i);
          opts.path = opts.path.slice(i + 1);
        }
      }
      let req;
      if (opts.followRedirects) {
        if (websocket._redirects === 0) {
          websocket._originalIpc = isIpcUrl;
          websocket._originalSecure = isSecure;
          websocket._originalHostOrSocketPath = isIpcUrl ? opts.socketPath : parsedUrl.host;
          const headers = options && options.headers;
          options = { ...options, headers: {} };
          if (headers) {
            for (const [key3, value] of Object.entries(headers)) {
              options.headers[key3.toLowerCase()] = value;
            }
          }
        } else if (websocket.listenerCount("redirect") === 0) {
          const isSameHost = isIpcUrl ? websocket._originalIpc ? opts.socketPath === websocket._originalHostOrSocketPath : false : websocket._originalIpc ? false : parsedUrl.host === websocket._originalHostOrSocketPath;
          if (!isSameHost || websocket._originalSecure && !isSecure) {
            delete opts.headers.authorization;
            delete opts.headers.cookie;
            if (!isSameHost) delete opts.headers.host;
            opts.auth = void 0;
          }
        }
        if (opts.auth && !options.headers.authorization) {
          options.headers.authorization = "Basic " + Buffer.from(opts.auth).toString("base64");
        }
        try {
          req = websocket._req = request(opts);
        } catch (err) {
          if (websocket._redirects === 0) throw err;
          emitErrorAndClose(websocket, err);
          return;
        }
        if (websocket._redirects) {
          websocket.emit("redirect", websocket.url, req);
        }
      } else {
        req = websocket._req = request(opts);
      }
      if (opts.timeout) {
        req.on("timeout", () => {
          abortHandshake(websocket, req, "Opening handshake has timed out");
        });
      }
      req.on("error", (err) => {
        if (req === null || req[kAborted]) return;
        req = websocket._req = null;
        emitErrorAndClose(websocket, err);
      });
      req.on("information", (info) => {
        if (req[kAborted]) return;
        abortHandshake(
          websocket,
          req,
          `Unexpected server response: ${info.statusCode}`
        );
      });
      req.on("response", (res) => {
        if (req[kAborted]) return;
        const location = res.headers.location;
        const statusCode = res.statusCode;
        if (location && opts.followRedirects && statusCode >= 300 && statusCode < 400) {
          if (++websocket._redirects > opts.maxRedirects) {
            abortHandshake(websocket, req, "Maximum redirects exceeded");
            return;
          }
          req.abort();
          let addr;
          try {
            addr = new URL2(location, address2);
          } catch (e) {
            const err = new SyntaxError(`Invalid URL: ${location}`);
            emitErrorAndClose(websocket, err);
            return;
          }
          initAsClient(websocket, addr, protocols, options);
        } else if (!websocket.emit("unexpected-response", req, res)) {
          abortHandshake(
            websocket,
            req,
            `Unexpected server response: ${res.statusCode}`
          );
        }
      });
      req.on("upgrade", (res, socket, head) => {
        if (req[kAborted]) return;
        websocket.emit("upgrade", res);
        if (websocket.readyState !== WebSocket2.CONNECTING) return;
        req = websocket._req = null;
        const upgrade2 = res.headers.upgrade;
        if (upgrade2 === void 0 || upgrade2.toLowerCase() !== "websocket") {
          abortHandshake(websocket, socket, "Invalid Upgrade header");
          return;
        }
        const digest = createHash3("sha1").update(key2 + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== digest) {
          abortHandshake(websocket, socket, "Invalid Sec-WebSocket-Accept header");
          return;
        }
        const serverProt = res.headers["sec-websocket-protocol"];
        let protError;
        if (serverProt !== void 0) {
          if (!protocolSet.size) {
            protError = "Server sent a subprotocol but none was requested";
          } else if (!protocolSet.has(serverProt)) {
            protError = "Server sent an invalid subprotocol";
          }
        } else if (protocolSet.size) {
          protError = "Server sent no subprotocol";
        }
        if (protError) {
          abortHandshake(websocket, socket, protError);
          return;
        }
        if (serverProt) websocket._protocol = serverProt;
        const secWebSocketExtensions = res.headers["sec-websocket-extensions"];
        if (secWebSocketExtensions !== void 0) {
          if (!perMessageDeflate) {
            const message = "Server sent a Sec-WebSocket-Extensions header but no extension was requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          let extensions;
          try {
            extensions = parse(secWebSocketExtensions);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          const extensionNames = Object.keys(extensions);
          if (extensionNames.length !== 1 || extensionNames[0] !== PerMessageDeflate2.extensionName) {
            const message = "Server indicated an extension that was not requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          try {
            perMessageDeflate.accept(extensions[PerMessageDeflate2.extensionName]);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          websocket._extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
        }
        websocket.setSocket(socket, head, {
          allowSynchronousEvents: opts.allowSynchronousEvents,
          generateMask: opts.generateMask,
          maxBufferedChunks: opts.maxBufferedChunks,
          maxFragments: opts.maxFragments,
          maxPayload: opts.maxPayload,
          skipUTF8Validation: opts.skipUTF8Validation
        });
      });
      if (opts.finishRequest) {
        opts.finishRequest(req, websocket);
      } else {
        req.end();
      }
      return opts;
    }
    function emitErrorAndClose(websocket, err) {
      websocket._readyState = WebSocket2.CLOSING;
      websocket._errorEmitted = true;
      websocket.emit("error", err);
      websocket.emitClose();
    }
    function netConnect(options) {
      options.path = options.socketPath;
      return net.connect(options);
    }
    function tlsConnect(options) {
      options.path = void 0;
      if (!options.servername && options.servername !== "") {
        options.servername = net.isIP(options.host) ? "" : options.host;
      }
      return tls.connect(options);
    }
    function abortHandshake(websocket, stream, message) {
      websocket._readyState = WebSocket2.CLOSING;
      const err = new Error(message);
      Error.captureStackTrace(err, abortHandshake);
      if (stream.setHeader) {
        stream[kAborted] = true;
        stream.abort();
        if (stream.socket && !stream.socket.destroyed) {
          stream.socket.destroy();
        }
        process.nextTick(emitErrorAndClose, websocket, err);
      } else {
        stream.destroy(err);
        stream.once("error", websocket.emit.bind(websocket, "error"));
        stream.once("close", websocket.emitClose.bind(websocket));
      }
    }
    function sendAfterClose(websocket, data, cb) {
      if (data) {
        const length = isBlob(data) ? data.size : toBuffer(data).length;
        if (websocket._socket) websocket._sender._bufferedBytes += length;
        else websocket._bufferedAmount += length;
      }
      if (cb) {
        const err = new Error(
          `WebSocket is not open: readyState ${websocket.readyState} (${readyStates[websocket.readyState]})`
        );
        process.nextTick(cb, err);
      }
    }
    function receiverOnConclude(code2, reason) {
      const websocket = this[kWebSocket];
      websocket._closeFrameReceived = true;
      websocket._closeCode = code2;
      if (reason.length === 0) {
        websocket._closeMessage = EMPTY_BUFFER;
      } else {
        websocket._closeMessage = Buffer.allocUnsafeSlow(reason.length);
        websocket._closeMessage.set(reason);
      }
      if (websocket._socket[kWebSocket] === void 0) return;
      websocket._socket.removeListener("data", socketOnData);
      process.nextTick(resume, websocket._socket);
      if (code2 === 1005) websocket.close();
      else websocket.close(code2, reason);
    }
    function receiverOnDrain() {
      const websocket = this[kWebSocket];
      if (!websocket.isPaused) websocket._socket.resume();
    }
    function receiverOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket._socket[kWebSocket] !== void 0) {
        websocket._socket.removeListener("data", socketOnData);
        process.nextTick(resume, websocket._socket);
        websocket.close(err[kStatusCode]);
      }
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function receiverOnFinish() {
      this[kWebSocket].emitClose();
    }
    function receiverOnMessage(data, isBinary) {
      this[kWebSocket].emit("message", data, isBinary);
    }
    function receiverOnPing(data) {
      const websocket = this[kWebSocket];
      if (websocket._autoPong && websocket.readyState === WebSocket2.OPEN) {
        if (websocket._maxPendingAutoPongs > 0 && websocket._pendingAutoPongs >= websocket._maxPendingAutoPongs) {
          websocket.terminate();
        } else {
          websocket._pendingAutoPongs++;
          websocket.pong(data, !this._isServer, websocket._autoPongComplete);
        }
      }
      websocket.emit("ping", data);
    }
    function autoPongComplete(websocket) {
      websocket._pendingAutoPongs--;
    }
    function receiverOnPong(data) {
      this[kWebSocket].emit("pong", data);
    }
    function resume(stream) {
      stream.resume();
    }
    function senderOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket.readyState === WebSocket2.CLOSED) return;
      if (websocket.readyState === WebSocket2.OPEN) {
        websocket._readyState = WebSocket2.CLOSING;
        setCloseTimer(websocket);
      }
      this._socket.end();
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function setCloseTimer(websocket) {
      websocket._closeTimer = setTimeout(
        websocket._socket.destroy.bind(websocket._socket),
        websocket._closeTimeout
      );
    }
    function socketOnClose() {
      const websocket = this[kWebSocket];
      this.removeListener("close", socketOnClose);
      this.removeListener("data", socketOnData);
      this.removeListener("end", socketOnEnd);
      websocket._readyState = WebSocket2.CLOSING;
      if (!this._readableState.endEmitted && !websocket._closeFrameReceived && !websocket._receiver._writableState.errorEmitted && this._readableState.length !== 0) {
        const chunk = this.read(this._readableState.length);
        websocket._receiver.write(chunk);
      }
      websocket._receiver.end();
      this[kWebSocket] = void 0;
      clearTimeout(websocket._closeTimer);
      if (websocket._receiver._writableState.finished || websocket._receiver._writableState.errorEmitted) {
        websocket.emitClose();
      } else {
        websocket._receiver.on("error", receiverOnFinish);
        websocket._receiver.on("finish", receiverOnFinish);
      }
    }
    function socketOnData(chunk) {
      if (!this[kWebSocket]._receiver.write(chunk)) {
        this.pause();
      }
    }
    function socketOnEnd() {
      const websocket = this[kWebSocket];
      websocket._readyState = WebSocket2.CLOSING;
      websocket._receiver.end();
      this.end();
    }
    function socketOnError() {
      const websocket = this[kWebSocket];
      this.removeListener("error", socketOnError);
      this.on("error", NOOP);
      if (websocket) {
        websocket._readyState = WebSocket2.CLOSING;
        this.destroy();
      }
    }
  }
});

// node_modules/ws/lib/stream.js
var require_stream = __commonJS({
  "node_modules/ws/lib/stream.js"(exports, module) {
    "use strict";
    var WebSocket2 = require_websocket();
    var { Duplex } = __require("stream");
    function emitClose(stream) {
      stream.emit("close");
    }
    function duplexOnEnd() {
      if (!this.destroyed && this._writableState.finished) {
        this.destroy();
      }
    }
    function duplexOnError(err) {
      this.removeListener("error", duplexOnError);
      this.destroy();
      if (this.listenerCount("error") === 0) {
        this.emit("error", err);
      }
    }
    function createWebSocketStream2(ws, options) {
      let terminateOnDestroy = true;
      const duplex = new Duplex({
        ...options,
        autoDestroy: false,
        emitClose: false,
        objectMode: false,
        writableObjectMode: false
      });
      ws.on("message", function message(msg, isBinary) {
        const data = !isBinary && duplex._readableState.objectMode ? msg.toString() : msg;
        if (!duplex.push(data)) ws.pause();
      });
      ws.once("error", function error(err) {
        if (duplex.destroyed) return;
        terminateOnDestroy = false;
        duplex.destroy(err);
      });
      ws.once("close", function close() {
        if (duplex.destroyed) return;
        duplex.push(null);
      });
      duplex._destroy = function(err, callback) {
        if (ws.readyState === ws.CLOSED) {
          callback(err);
          process.nextTick(emitClose, duplex);
          return;
        }
        let called = false;
        ws.once("error", function error(err2) {
          called = true;
          callback(err2);
        });
        ws.once("close", function close() {
          if (!called) callback(err);
          process.nextTick(emitClose, duplex);
        });
        if (terminateOnDestroy) ws.terminate();
      };
      duplex._final = function(callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._final(callback);
          });
          return;
        }
        if (ws._socket === null) return;
        if (ws._socket._writableState.finished) {
          callback();
          if (duplex._readableState.endEmitted) duplex.destroy();
        } else {
          ws._socket.once("finish", function finish() {
            callback();
          });
          ws.close();
        }
      };
      duplex._read = function() {
        if (ws.isPaused) ws.resume();
      };
      duplex._write = function(chunk, encoding, callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._write(chunk, encoding, callback);
          });
          return;
        }
        ws.send(chunk, callback);
      };
      duplex.on("end", duplexOnEnd);
      duplex.on("error", duplexOnError);
      return duplex;
    }
    module.exports = createWebSocketStream2;
  }
});

// node_modules/ws/lib/subprotocol.js
var require_subprotocol = __commonJS({
  "node_modules/ws/lib/subprotocol.js"(exports, module) {
    "use strict";
    var { tokenChars } = require_validation();
    function parse(header) {
      const protocols = /* @__PURE__ */ new Set();
      let start = -1;
      let end = -1;
      let i = 0;
      for (i; i < header.length; i++) {
        const code2 = header.charCodeAt(i);
        if (end === -1 && tokenChars[code2] === 1) {
          if (start === -1) start = i;
        } else if (i !== 0 && (code2 === 32 || code2 === 9)) {
          if (end === -1 && start !== -1) end = i;
        } else if (code2 === 44) {
          if (start === -1) {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
          if (end === -1) end = i;
          const protocol2 = header.slice(start, end);
          if (protocols.has(protocol2)) {
            throw new SyntaxError(`The "${protocol2}" subprotocol is duplicated`);
          }
          protocols.add(protocol2);
          start = end = -1;
        } else {
          throw new SyntaxError(`Unexpected character at index ${i}`);
        }
      }
      if (start === -1 || end !== -1) {
        throw new SyntaxError("Unexpected end of input");
      }
      const protocol = header.slice(start, i);
      if (protocols.has(protocol)) {
        throw new SyntaxError(`The "${protocol}" subprotocol is duplicated`);
      }
      protocols.add(protocol);
      return protocols;
    }
    module.exports = { parse };
  }
});

// node_modules/ws/lib/websocket-server.js
var require_websocket_server = __commonJS({
  "node_modules/ws/lib/websocket-server.js"(exports, module) {
    "use strict";
    var EventEmitter = __require("events");
    var http = __require("http");
    var { Duplex } = __require("stream");
    var { createHash: createHash3 } = __require("crypto");
    var extension2 = require_extension();
    var PerMessageDeflate2 = require_permessage_deflate();
    var subprotocol2 = require_subprotocol();
    var WebSocket2 = require_websocket();
    var { CLOSE_TIMEOUT, GUID, kWebSocket } = require_constants();
    var keyRegex = /^[+/0-9A-Za-z]{22}==$/;
    var RUNNING = 0;
    var CLOSING = 1;
    var CLOSED = 2;
    var WebSocketServer2 = class extends EventEmitter {
      /**
       * Create a `WebSocketServer` instance.
       *
       * @param {Object} options Configuration options
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Boolean} [options.autoPong=true] Specifies whether or not to
       *     automatically send a pong in response to a ping
       * @param {Number} [options.backlog=511] The maximum length of the queue of
       *     pending connections
       * @param {Boolean} [options.clientTracking=true] Specifies whether or not to
       *     track clients
       * @param {Number} [options.closeTimeout=30000] Duration in milliseconds to
       *     wait for the closing handshake to finish after `websocket.close()` is
       *     called
       * @param {Function} [options.handleProtocols] A hook to handle protocols
       * @param {String} [options.host] The hostname where to bind the server
       * @param {Number} [options.maxBufferedChunks=262144] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=16384] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=104857600] The maximum allowed message
       *     size
       * @param {Number} [options.maxPendingAutoPongs=60] The maximum number of
       *     pending automatic pongs
       * @param {Boolean} [options.noServer=false] Enable no server mode
       * @param {String} [options.path] Accept only connections matching this path
       * @param {(Boolean|Object)} [options.perMessageDeflate=false] Enable/disable
       *     permessage-deflate
       * @param {Number} [options.port] The port where to bind the server
       * @param {(http.Server|https.Server)} [options.server] A pre-created HTTP/S
       *     server to use
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @param {Function} [options.verifyClient] A hook to reject connections
       * @param {Function} [options.WebSocket=WebSocket] Specifies the `WebSocket`
       *     class to use. It must be the `WebSocket` class or class that extends it
       * @param {Function} [callback] A listener for the `listening` event
       */
      constructor(options, callback) {
        super();
        options = {
          allowSynchronousEvents: true,
          autoPong: true,
          maxBufferedChunks: 256 * 1024,
          maxFragments: 16 * 1024,
          maxPayload: 100 * 1024 * 1024,
          maxPendingAutoPongs: 60,
          skipUTF8Validation: false,
          perMessageDeflate: false,
          handleProtocols: null,
          clientTracking: true,
          closeTimeout: CLOSE_TIMEOUT,
          verifyClient: null,
          noServer: false,
          backlog: null,
          // use default (511 as implemented in net.js)
          server: null,
          host: null,
          path: null,
          port: null,
          WebSocket: WebSocket2,
          ...options
        };
        if (options.port == null && !options.server && !options.noServer || options.port != null && (options.server || options.noServer) || options.server && options.noServer) {
          throw new TypeError(
            'One and only one of the "port", "server", or "noServer" options must be specified'
          );
        }
        if (options.port != null) {
          this._server = http.createServer((req, res) => {
            const body = http.STATUS_CODES[426];
            res.writeHead(426, {
              Connection: "Upgrade",
              "Content-Length": body.length,
              "Content-Type": "text/plain",
              Upgrade: "websocket"
            });
            res.end(body);
          });
          this._server.listen(
            options.port,
            options.host,
            options.backlog,
            callback
          );
        } else if (options.server) {
          this._server = options.server;
        }
        if (this._server) {
          const emitConnection = this.emit.bind(this, "connection");
          this._removeListeners = addListeners(this._server, {
            listening: this.emit.bind(this, "listening"),
            error: this.emit.bind(this, "error"),
            upgrade: (req, socket, head) => {
              this.handleUpgrade(req, socket, head, emitConnection);
            }
          });
        }
        if (options.perMessageDeflate === true) options.perMessageDeflate = {};
        if (options.clientTracking) {
          this.clients = /* @__PURE__ */ new Set();
          this._shouldEmitClose = false;
        }
        this.options = options;
        this._state = RUNNING;
      }
      /**
       * Returns the bound address, the address family name, and port of the server
       * as reported by the operating system if listening on an IP socket.
       * If the server is listening on a pipe or UNIX domain socket, the name is
       * returned as a string.
       *
       * @return {(Object|String|null)} The address of the server
       * @public
       */
      address() {
        if (this.options.noServer) {
          throw new Error('The server is operating in "noServer" mode');
        }
        if (!this._server) return null;
        return this._server.address();
      }
      /**
       * Stop the server from accepting new connections and emit the `'close'` event
       * when all existing connections are closed.
       *
       * @param {Function} [cb] A one-time listener for the `'close'` event
       * @public
       */
      close(cb) {
        if (this._state === CLOSED) {
          if (cb) {
            this.once("close", () => {
              cb(new Error("The server is not running"));
            });
          }
          process.nextTick(emitClose, this);
          return;
        }
        if (cb) this.once("close", cb);
        if (this._state === CLOSING) return;
        this._state = CLOSING;
        if (this.options.noServer || this.options.server) {
          if (this._server) {
            this._removeListeners();
            this._removeListeners = this._server = null;
          }
          if (this.clients) {
            if (!this.clients.size) {
              process.nextTick(emitClose, this);
            } else {
              this._shouldEmitClose = true;
            }
          } else {
            process.nextTick(emitClose, this);
          }
        } else {
          const server = this._server;
          this._removeListeners();
          this._removeListeners = this._server = null;
          server.close(() => {
            emitClose(this);
          });
        }
      }
      /**
       * See if a given request should be handled by this server instance.
       *
       * @param {http.IncomingMessage} req Request object to inspect
       * @return {Boolean} `true` if the request is valid, else `false`
       * @public
       */
      shouldHandle(req) {
        if (this.options.path) {
          const index = req.url.indexOf("?");
          const pathname = index !== -1 ? req.url.slice(0, index) : req.url;
          if (pathname !== this.options.path) return false;
        }
        return true;
      }
      /**
       * Handle a HTTP Upgrade request.
       *
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @public
       */
      handleUpgrade(req, socket, head, cb) {
        socket.on("error", socketOnError);
        const key2 = req.headers["sec-websocket-key"];
        const upgrade2 = req.headers.upgrade;
        const version = req.headers["sec-websocket-version"];
        if (req.method !== "GET") {
          const message = "Invalid HTTP method";
          abortHandshakeOrEmitwsClientError(this, req, socket, 405, message, {
            Allow: "GET"
          });
          return;
        }
        if (upgrade2 === void 0 || upgrade2.toLowerCase() !== "websocket") {
          const message = "Invalid Upgrade header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (key2 === void 0 || !keyRegex.test(key2)) {
          const message = "Missing or invalid Sec-WebSocket-Key header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (version !== "13" && version !== "8") {
          const message = "Missing or invalid Sec-WebSocket-Version header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message, {
            "Sec-WebSocket-Version": "13, 8"
          });
          return;
        }
        if (!this.shouldHandle(req)) {
          abortHandshake(socket, 400);
          return;
        }
        const secWebSocketProtocol = req.headers["sec-websocket-protocol"];
        let protocols = /* @__PURE__ */ new Set();
        if (secWebSocketProtocol !== void 0) {
          try {
            protocols = subprotocol2.parse(secWebSocketProtocol);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Protocol header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        const secWebSocketExtensions = req.headers["sec-websocket-extensions"];
        const extensions = {};
        if (this.options.perMessageDeflate && secWebSocketExtensions !== void 0) {
          const perMessageDeflate = new PerMessageDeflate2({
            ...this.options.perMessageDeflate,
            isServer: true,
            maxPayload: this.options.maxPayload
          });
          try {
            const offers = extension2.parse(secWebSocketExtensions);
            if (offers[PerMessageDeflate2.extensionName]) {
              perMessageDeflate.accept(offers[PerMessageDeflate2.extensionName]);
              extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
            }
          } catch (err) {
            const message = "Invalid or unacceptable Sec-WebSocket-Extensions header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        if (this.options.verifyClient) {
          const info = {
            origin: req.headers[`${version === "8" ? "sec-websocket-origin" : "origin"}`],
            secure: !!(req.socket.authorized || req.socket.encrypted),
            req
          };
          if (this.options.verifyClient.length === 2) {
            this.options.verifyClient(info, (verified, code2, message, headers) => {
              if (!verified) {
                return abortHandshake(socket, code2 || 401, message, headers);
              }
              this.completeUpgrade(
                extensions,
                key2,
                protocols,
                req,
                socket,
                head,
                cb
              );
            });
            return;
          }
          if (!this.options.verifyClient(info)) return abortHandshake(socket, 401);
        }
        this.completeUpgrade(extensions, key2, protocols, req, socket, head, cb);
      }
      /**
       * Upgrade the connection to WebSocket.
       *
       * @param {Object} extensions The accepted extensions
       * @param {String} key The value of the `Sec-WebSocket-Key` header
       * @param {Set} protocols The subprotocols
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @throws {Error} If called more than once with the same socket
       * @private
       */
      completeUpgrade(extensions, key2, protocols, req, socket, head, cb) {
        if (!socket.readable || !socket.writable) return socket.destroy();
        if (socket[kWebSocket]) {
          throw new Error(
            "server.handleUpgrade() was called more than once with the same socket, possibly due to a misconfiguration"
          );
        }
        if (this._state > RUNNING) return abortHandshake(socket, 503);
        const digest = createHash3("sha1").update(key2 + GUID).digest("base64");
        const headers = [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${digest}`
        ];
        const ws = new this.options.WebSocket(null, void 0, this.options);
        if (protocols.size) {
          const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
          if (protocol) {
            headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
            ws._protocol = protocol;
          }
        }
        if (extensions[PerMessageDeflate2.extensionName]) {
          const params = extensions[PerMessageDeflate2.extensionName].params;
          const value = extension2.format({
            [PerMessageDeflate2.extensionName]: [params]
          });
          headers.push(`Sec-WebSocket-Extensions: ${value}`);
          ws._extensions = extensions;
        }
        this.emit("headers", headers, req);
        socket.write(headers.concat("\r\n").join("\r\n"));
        socket.removeListener("error", socketOnError);
        ws.setSocket(socket, head, {
          allowSynchronousEvents: this.options.allowSynchronousEvents,
          maxBufferedChunks: this.options.maxBufferedChunks,
          maxFragments: this.options.maxFragments,
          maxPayload: this.options.maxPayload,
          skipUTF8Validation: this.options.skipUTF8Validation
        });
        if (this.clients) {
          this.clients.add(ws);
          ws.on("close", () => {
            this.clients.delete(ws);
            if (this._shouldEmitClose && !this.clients.size) {
              process.nextTick(emitClose, this);
            }
          });
        }
        cb(ws, req);
      }
    };
    module.exports = WebSocketServer2;
    function addListeners(server, map) {
      for (const event of Object.keys(map)) server.on(event, map[event]);
      return function removeListeners() {
        for (const event of Object.keys(map)) {
          server.removeListener(event, map[event]);
        }
      };
    }
    function emitClose(server) {
      server._state = CLOSED;
      server.emit("close");
    }
    function socketOnError() {
      this.destroy();
    }
    function abortHandshake(socket, code2, message, headers) {
      message = message || http.STATUS_CODES[code2];
      headers = {
        Connection: "close",
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(message),
        ...headers
      };
      socket.once("finish", socket.destroy);
      socket.end(
        `HTTP/1.1 ${code2} ${http.STATUS_CODES[code2]}\r
` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join("\r\n") + "\r\n\r\n" + message
      );
    }
    function abortHandshakeOrEmitwsClientError(server, req, socket, code2, message, headers) {
      if (server.listenerCount("wsClientError")) {
        const err = new Error(message);
        Error.captureStackTrace(err, abortHandshakeOrEmitwsClientError);
        server.emit("wsClientError", err, socket, req);
      } else {
        abortHandshake(socket, code2, message, headers);
      }
    }
  }
});

// node_modules/ws/wrapper.mjs
var import_stream, import_extension, import_permessage_deflate, import_receiver, import_sender, import_subprotocol, import_websocket, import_websocket_server;
var init_wrapper = __esm({
  "node_modules/ws/wrapper.mjs"() {
    import_stream = __toESM(require_stream(), 1);
    import_extension = __toESM(require_extension(), 1);
    import_permessage_deflate = __toESM(require_permessage_deflate(), 1);
    import_receiver = __toESM(require_receiver(), 1);
    import_sender = __toESM(require_sender(), 1);
    import_subprotocol = __toESM(require_subprotocol(), 1);
    import_websocket = __toESM(require_websocket(), 1);
    import_websocket_server = __toESM(require_websocket_server(), 1);
  }
});

// cli/src/local-node.ts
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { APPLY_EXTRINSIC_ERROR, BuildBlockMode, inherentProviders } from "@acala-network/chopsticks-core";
import substrate from "@acala-network/chopsticks-core/rpc/substrate/index";
import { hexToU8a as hexToU8a11, stringCamelCase, stringToU8a as stringToU8a4, u8aConcat as u8aConcat5, u8aToHex as u8aToHex10 } from "@polkadot/util";
import { blake2AsU8a as blake2AsU8a2, decodeAddress } from "@polkadot/util-crypto";
async function startNode(o) {
  const { guard, cache, netuid, onStep, origins = [] } = o;
  if (o.port === REAL_NODE_PORT)
    throw new Unsafe(`port ${REAL_NODE_PORT} is where a real local node listens; dryfork never uses it`);
  const block = o.block ?? (await finalizedHead(guard)).number;
  const f = await openFork({
    block,
    guard,
    ...cache && { cache },
    chain: { buildBlockMode: BuildBlockMode.Manual, inherentProviders: inherentProviders.slice(0, 1) }
  });
  const { chain } = f;
  onStep?.(`forked mainnet after block ${block}, runtime ${f.spec}`);
  const token = randomBytes(24).toString("hex");
  const genesis = u8aToHex10(blake2AsU8a2(u8aConcat5(stringToU8a4("dryfork"), hexToU8a11(f.hash)), 256));
  const now = f.layer;
  const edits = [];
  const edit = async (label, key2, value) => {
    if (await stored2(now, key2) === value) return;
    edits.push(await editOf(f, now, label, key2, value, "both"));
    chain.head.pushStorageLayer().set(key2, value ?? "Deleted");
    now.apply([[key2, value]]);
  };
  await edit("own genesis hash", f.entry("System.BlockHash").key(new Uint8Array(4)), genesis);
  const alice = await devKey("Alice");
  const bob = await devKey("Bob");
  for (const [name, { publicKey }] of [
    ["Alice", alice],
    ["Bob", bob]
  ]) {
    const account = f.registry.createType("AccountInfo", {
      nonce: 0,
      providers: 1,
      data: { free: FUNDS }
    });
    await edit(`1,000 test TAO for ${name}`, f.entry("System.Account").key(publicKey), account.toHex());
  }
  let ready = Promise.resolve();
  const loadAhead = () => {
    ready = loadNextBlock(f, { layer: now, block: chain.head.number }).catch(
      (e) => onStep?.(`could not load ahead, so the next block takes longer: ${e.message}`)
    );
  };
  await loadNextBlock(f);
  onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`);
  await cache?.save(f.store).catch(() => {
  });
  const dropped = /* @__PURE__ */ new Map();
  chain.txPool.event.on(APPLY_EXTRINSIC_ERROR, ([tx, e]) => {
    dropped.set(tx, String(e?.message ?? e?.toString?.() ?? e));
  });
  let queue = Promise.resolve();
  const inTurn = (work) => {
    const mine = queue.then(work);
    queue = mine.catch(() => {
    });
    return mine;
  };
  const newBlock = async () => {
    await ready;
    const b = await chain.newBlock();
    now.apply(Object.entries(await b.storageDiff()));
    loadAhead();
    return b;
  };
  const produce = () => inTurn(async () => {
    if (chain.txPool.pendingExtrinsics.length) await newBlock();
  }).catch((e) => onStep?.(`a block could not be built: ${e.message}`));
  const who = async (name) => {
    if (name === "owner") return ownerOf(f, now, netuid);
    const slot = /^(uid|coldkey):(\d+)$/.exec(name);
    if (slot) {
      const hotkey = await stored2(now, f.entry("Keys").key(u16le(netuid), u16le(Number(slot[2]))));
      if (!hotkey) throw new Usage(`subnet ${netuid} has no slot ${slot[2]}`);
      if (slot[1] === "uid") return hotkey;
      return await stored2(now, f.entry("Owner").key(hexToU8a11(hotkey))) ?? hotkey;
    }
    try {
      return u8aToHex10(decodeAddress(name));
    } catch {
      throw new Usage(`"${name}" is not owner, uid:<slot>, coldkey:<slot> or an address`);
    }
  };
  const control2 = {
    dryfork_info: async () => ({ netuid, forkedAt: block, head: chain.head.number, genesis, edits }),
    /** one call as any key: no private key exists, only this fork's engine takes the placeholder signature */
    dryfork_as: async ({ from, call, args }) => {
      const sender = await who(from);
      const [pallet, method] = call.split(".").map((t) => stringCamelCase(t));
      const make = (await chain.head.meta).tx[pallet]?.[method];
      if (!make) throw new Usage(`this runtime has no call ${call}`);
      if (args.length !== make.meta.args.length)
        throw new Usage(
          `${call} takes ${make.meta.args.length} arguments: ${make.meta.args.map((a) => a.name).join(", ")}`
        );
      let encoded;
      try {
        encoded = make(...args);
      } catch (e) {
        throw new Usage(`${call} does not take these arguments: ${e.message}`);
      }
      const { tx, b, invalid } = await inTurn(async () => {
        await ready;
        const tx2 = await impersonate(f, now, sender, encoded);
        try {
          await chain.submitExtrinsic(tx2);
        } catch (e) {
          return { tx: tx2, invalid: JSON.stringify(e?.toHuman?.() ?? e) };
        }
        return { tx: tx2, b: await newBlock() };
      });
      if (!b) return result(sender, call, `invalid transaction: ${invalid}`);
      const at = (await b.extrinsics).indexOf(tx);
      const events = await stored2(now, f.entry("System.Events").key());
      return result(
        sender,
        call,
        at < 0 ? dropped.get(tx) ?? "the block did not take the transaction" : refusalIn(f, events, at)
      );
    },
    /** let the published test key //Alice act for the owner, or set a validator's weights, by the chain's own means */
    dryfork_delegate: async ({ role }) => {
      const before = edits.length;
      const as = { account: "0x" };
      if (role === "owner") {
        as.account = await who("owner");
        const e = f.entry("Proxy.Proxies");
        const key2 = e.key(hexToU8a11(as.account));
        const type = f.registry.createLookupType(e.valueTypeId);
        const old = await stored2(now, key2);
        const had = old ? f.registry.createType(type, hexToU8a11(old)) : null;
        const list2 = had ? had[0].toJSON() : [];
        if (!list2.some((d) => address(decodeAddress(d.delegate)) === address(alice.publicKey))) {
          const all = [...list2, { delegate: address(alice.publicKey), proxyType: "Owner", delay: 0 }];
          const value = f.registry.createType(type, [all, had ? had[1].toString() : 0]);
          await edit("Alice may act for the owner (proxy type 'Owner')", key2, value.toHex());
        }
      } else {
        const uid = /^uid:(\d+)$/.exec(role)?.[1] ?? (role === "validator" ? "" : void 0);
        if (uid === void 0) throw new Usage("delegate takes owner, validator or uid:<slot>");
        as.uid = uid === "" ? await largestValidator(f, now, netuid) : Number(uid);
        as.account = await who(`uid:${as.uid}`);
        const key2 = f.entry("MechWeightDelegate").key(u16le(netuid), hexToU8a11(as.account));
        await edit(`Alice may set the weights of slot ${as.uid}`, key2, u8aToHex10(alice.publicKey));
        const wait = f.entry("WeightsSetRateLimit").key(u16le(netuid));
        if (toNumber(await effective(f, now, "WeightsSetRateLimit", u16le(netuid))))
          await edit("no wait between two sets of weights", wait, u8aToHex10(u64le(0)));
      }
      return {
        ...as,
        account: address(as.account),
        alice: address(alice.publicKey),
        edits: edits.slice(before)
      };
    }
  };
  const result = (from, call, error) => ({
    from: address(from),
    call,
    block: chain.head.number,
    error
  });
  const handlers = substrate;
  const answer = async (method, given, subs) => {
    if (method.startsWith("dryfork_")) {
      const [secret, params] = Array.isArray(given) ? given : [];
      if (secret !== token) throw rpcError(NOT_FOUND, `${method} needs the token of this run`);
      const run = Object.hasOwn(control2, method) ? control2[method] : void 0;
      if (!run) throw rpcError(NOT_FOUND, `Method not found: ${method}`);
      return run(params ?? {});
    }
    const name = method === "account_nextIndex" ? "system_accountNextIndex" : method;
    let p = Array.isArray(given) ? given : [];
    if (name === "rpc_methods")
      return { version: 1, methods: [...Object.keys(handlers), "account_nextIndex"].sort() };
    if (name === "chain_getBlockHash" && (p[0] === 0 || p[0] === "0x0")) return genesis;
    if (!Object.hasOwn(handlers, name)) throw rpcError(NOT_FOUND, `Method not found: ${method}`);
    if (name === "state_call" && typeof p[1] === "string" && !p[1].startsWith("0x"))
      p = [p[0], `0x${p[1]}`, ...p.slice(2)];
    const out = await handlers[name]({ chain }, p, subs);
    if (name.startsWith("author_submit")) void produce();
    return out ?? null;
  };
  const server = createServer((_, r) => r.writeHead(405).end());
  const sockets = new import_websocket_server.default({
    server,
    maxPayload: 1 << 27,
    // a web page can open a socket to this machine; browsers always name the page's origin
    verifyClient: ({ req }) => req.headers.origin === void 0 || origins.includes(req.headers.origin)
  });
  sockets.on("connection", (ws) => {
    const open = /* @__PURE__ */ new Map();
    const send = (data) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(data));
    const subs = {
      subscribe: (method, id, stop = () => {
      }) => {
        open.set(id, stop);
        return (data) => open.has(id) && send({ jsonrpc: "2.0", method, params: { result: data, subscription: id } });
      },
      unsubscribe: (id) => {
        open.get(id)?.(id);
        open.delete(id);
      }
    };
    ws.on("close", () => {
      for (const [id, stop] of open) stop(id);
      open.clear();
    });
    const one = async (q) => {
      const id = q?.id ?? null;
      try {
        if (typeof q?.method !== "string") throw rpcError(-32600, "Invalid request");
        return { jsonrpc: "2.0", id, result: await answer(q.method, q.params, subs) };
      } catch (e) {
        const code2 = typeof e.code === "number" ? e.code : e instanceof Usage ? -32602 : 1;
        return { jsonrpc: "2.0", id, error: { code: code2, message: String(e.message), data: e.data } };
      }
    };
    ws.on("message", async (raw) => {
      let q;
      try {
        q = JSON.parse(String(raw));
      } catch {
        return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      }
      send(Array.isArray(q) ? await Promise.all(q.map(one)) : await one(q));
    });
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(o.port ?? 0, LOOPBACK, done);
  });
  const { port } = server.address();
  return {
    url: `ws://${LOOPBACK}:${port}`,
    port,
    token,
    netuid,
    genesis,
    forkedAt: block,
    spec: f.spec,
    edits,
    f,
    head: () => chain.head.number,
    close: async () => {
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      await new Promise((r) => server.close(r));
    }
  };
}
var LOOPBACK, REAL_NODE_PORT, FUNDS, NOT_FOUND, rpcError;
var init_local_node = __esm({
  "cli/src/local-node.ts"() {
    "use strict";
    init_src();
    init_wrapper();
    init_dev_wallet();
    LOOPBACK = "127.0.0.1";
    REAL_NODE_PORT = 9944;
    FUNDS = 1000000000000n;
    NOT_FOUND = -32601;
    rpcError = (code2, message) => Object.assign(new Error(message), { code: code2 });
  }
});

// cli/src/proof-list.ts
import { createHash as createHash2 } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
function pickRows(list2, { row, set }) {
  if (row !== void 0) {
    const found = list2.find((r) => r.id === row.toUpperCase());
    if (!found) throw new Usage(`there is no row ${row}: they are C1 to C18 and 1 to 117`);
    return [found];
  }
  const wanted = (set ?? "").toUpperCase();
  if (!PROOF_SETS.includes(wanted)) throw new Usage("--set takes C, R, H or J");
  return list2.filter((r) => r.set === wanted);
}
async function runRow(r, o) {
  const { guard, version, ...rest } = o;
  const started = Date.now();
  const [requests, throttled] = [guard.requests, guard.throttled];
  const base = {
    version: 1,
    row: r.id,
    set: r.set,
    netuid: r.row.netuid,
    block: r.set === "C" ? r.row.epoch : r.row.block
  };
  const cost = () => ({
    seconds: (Date.now() - started) / 1e3,
    requests: guard.requests - requests,
    throttled: guard.throttled - throttled,
    startedAt: new Date(started).toISOString(),
    dryfork: version
  });
  try {
    if (r.set === "C") {
      const p2 = await proveChange(r.row, { guard, ...rest });
      return {
        ...base,
        blockHash: p2.blockHash,
        spec: p2.spec,
        epochMode: p2.epochMode,
        verdict: p2.verdict,
        entries: p2.entries,
        equal: p2.equal,
        moved: p2.moved,
        movedEqual: p2.movedEqual,
        misses: p2.misses.map((m) => m.name),
        transactions: p2.transactions,
        outsideResultSet: p2.outsideResultSet,
        namesNotInRuntime: p2.absent,
        realChange: p2.realChange,
        slotsMoved: p2.slots.length,
        loadSeconds: p2.loadSeconds,
        ...cost()
      };
    }
    const p = await proveEpoch({ netuid: r.row.netuid, block: r.row.block, guard, ...rest });
    return {
      ...base,
      blockHash: p.mainnetHash,
      spec: p.spec,
      epochMode: p.epochMode,
      verdict: p.verdict,
      entries: p.entries,
      equal: p.equal,
      moved: p.moved,
      movedEqual: p.movedEqual,
      misses: p.differences.map((d) => d.name),
      transactions: p.transactions ?? null,
      outsideResultSet: p.wholeBlock.differing,
      namesNotInRuntime: p.absent,
      alphaPaid: p.alphaPaid,
      paySumOff: p.paySumOff,
      loadSeconds: p.loadSeconds,
      ...cost()
    };
  } catch (e) {
    if (e instanceof NodeUnavailable) throw e;
    return { ...base, verdict: "could not run", why: e.message, ...cost() };
  }
}
var LISTS, PROOF_SETS, read, proofList, isEqual, describeLine, finished, append;
var init_proof_list = __esm({
  "cli/src/proof-list.ts"() {
    "use strict";
    init_src();
    LISTS = {
      "proof-epochs-v1.json": "3f8232b4eedddfa4eed15cec83007573d0dfdcc79951b52ce9cee11f281a9761",
      "proof-changes-v1.json": "daa98f706020a770e46845f0c5f1bbd1068b0999d45362cc7e7b5bed5c775e00"
    };
    PROOF_SETS = ["C", "R", "H", "J"];
    read = (name, folder2) => {
      const bytes = readFileSync(new URL(name, folder2));
      const hash = createHash2("sha256").update(bytes).digest("hex");
      if (hash !== LISTS[name]) throw new Integrity(`evidence/${name} was changed: its SHA-256 is ${hash}`);
      return JSON.parse(bytes.toString()).rows;
    };
    proofList = (folder2) => [
      ...read("proof-changes-v1.json", folder2).map((row, i) => ({
        id: `C${i + 1}`,
        set: "C",
        row
      })),
      ...read("proof-epochs-v1.json", folder2).map((row) => ({ id: String(row.row), set: row.set, row }))
    ];
    isEqual = (l) => !["different", "could not run"].includes(l.verdict);
    describeLine = (l) => `${l.row.padStart(4)}  subnet ${String(l.netuid).padStart(3)}  block ${l.block}  ${l.verdict}${l.entries === void 0 ? "" : `: ${l.equal} of ${l.entries} values, ${l.movedEqual} of ${l.moved} moved`}${l.realChange ? `; ${l.realChange.text} changed ${l.realChange.changedEntries}` : ""}${l.why ? `: ${l.why}` : ""}  (${l.seconds.toFixed(0)} s)`;
    finished = (file) => {
      try {
        const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
        return new Set(
          lines.map((l) => JSON.parse(l)).filter((l) => l.verdict !== "could not run").map((l) => l.row)
        );
      } catch {
        return /* @__PURE__ */ new Set();
      }
    };
    append = (file, line) => appendFileSync(file, `${JSON.stringify(line)}
`);
  }
});

// cli/src/run.ts
import { spawn } from "node:child_process";
import { existsSync, mkdirSync as mkdirSync2, mkdtempSync, readdirSync, readFileSync as readFileSync2, rmSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2, tmpdir } from "node:os";
import { basename, delimiter, join as join3, resolve } from "node:path";
import { fileURLToPath } from "node:url";
function announce(n) {
  mkdirSync2(folder(), { recursive: true, mode: 448 });
  const file = join3(folder(), `${n.port}.json`);
  const { url, port, token, netuid, genesis, forkedAt } = n;
  const running = { url, port, token, netuid, pid: process.pid, genesis, forkedAt };
  writeFileSync2(file, JSON.stringify(running), { mode: 384 });
  return () => rmSync(file, { force: true });
}
function findRunning(port) {
  const files = existsSync(folder()) ? readdirSync(folder()).filter((f) => f.endsWith(".json")) : [];
  const nodes = files.flatMap((f) => {
    const n = JSON.parse(readFileSync2(join3(folder(), f), "utf8"));
    if (alive(n.pid)) return [n];
    rmSync(join3(folder(), f), { force: true });
    return [];
  });
  const wanted = port === void 0 ? nodes : nodes.filter((n) => n.port === port);
  if (!wanted.length)
    throw new Usage(
      `no local node is running${port ? ` on port ${port}` : ""}: start one with "dryfork up --netuid <n>"`
    );
  if (wanted.length > 1)
    throw new Usage(
      `${wanted.length} local nodes are running: say which with --port ${wanted.map((n) => n.port).join(" or ")}`
    );
  return wanted[0];
}
function control(n, method, params = {}) {
  return new Promise((done, fail) => {
    const ws = new import_websocket.default(n.url);
    ws.on("error", (e) => fail(new Error(`the local node does not answer: ${e.message}`)));
    ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [n.token, params] })));
    ws.on("close", () => fail(new Error("the local node closed the connection")));
    ws.on("message", (raw) => {
      const { result, error } = JSON.parse(String(raw));
      if (error) fail(error.code === -32602 ? new Usage(error.message) : new Error(error.message));
      else done(result);
      ws.terminate();
    });
  });
}
function checkCommand(command, url) {
  const [program, ...args] = command;
  if (!program)
    throw new Usage('run needs a command after "--", for example: dryfork run -- btcli subnets list');
  const flag = isPython(program) && skipsStartup(args);
  if (flag)
    throw new Unsafe(
      `"${program} ${flag}" skips Python's start-up files, and with them the guard that keeps this program on its fork`
    );
  if (!/btcli/.test(command.slice(0, 4).join(" "))) return;
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = args[i].startsWith("--") ? args[i].split(/=(.*)/s) : [args[i], void 0];
    const value = inline ?? args[i + 1] ?? "";
    if (NETWORKS.includes(name) && value !== url)
      throw new Unsafe(`${name} ${value}: inside "dryfork run" a program may only use its fork, ${url}`);
    if (FALLBACKS.includes(name) && value !== "none")
      throw new Unsafe(`${name} ${value}: a second endpoint would be the real chain`);
    if (WALLETS.includes(name))
      throw new Unsafe(
        `${name} ${value}: dryfork does not open a wallet of yours. A real key has no place on a fork; use the test wallet "${DEV_WALLET}"`
      );
    if (NAMES.includes(name) && /[/\\~]/.test(value))
      throw new Unsafe(
        `${name} ${value}: a wallet is named here, not a path. The test wallet is "${DEV_WALLET}"`
      );
    if (SIGNERS.includes(name) || PASSWORDS.includes(name))
      throw new Unsafe(
        `${name}: this signs with a real key. On the fork, use the test wallet "${DEV_WALLET}"`
      );
  }
}
function checkFirstLine(program) {
  const found = program.includes("/") ? resolve(program) : (process.env.PATH ?? "").split(delimiter).map((d) => join3(d, program)).find((p) => existsSync(p));
  if (!found || !existsSync(found)) throw new Usage(`there is no program called ${program}`);
  const first = readFileSync2(found).subarray(0, 512).toString("latin1").split("\n")[0];
  if (!first.startsWith("#!") || !/python|pypy/.test(first)) return;
  const words = first.split(/\s+/);
  const flag = skipsStartup(words.slice(words.findIndex((w) => /(python|pypy)[\d.]*$/.test(w)) + 1));
  if (flag)
    throw new Unsafe(
      `${found} starts Python with ${flag}, which skips the guard. Run it as: dryfork run -- python ${found}`
    );
}
function safeEnvironment(n, home, report, from = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(from)) if (v !== void 0 && !/^(BT_|DRYFORK_)/i.test(k)) env[k] = v;
  const old = from.HOME ?? homedir2();
  for (const [name, at] of [
    ["PYENV_ROOT", ".pyenv"],
    ["PYTHONUSERBASE", ".local"]
  ])
    if (!env[name] && existsSync(join3(old, at))) env[name] = join3(old, at);
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join3(home, ".config"),
    PYTHONPATH: [STARTUP, env.PYTHONPATH].filter(Boolean).join(delimiter),
    DRYFORK_ALLOW: `127.0.0.1:${n.port}`,
    DRYFORK_REPORT: report,
    BT_NETWORK: n.url,
    BT_CHAIN_ENDPOINT: n.url,
    BT_FALLBACK_ENDPOINTS: "none",
    BT_ARCHIVE_ENDPOINTS: "none"
  };
}
async function runGuarded(command, n) {
  checkCommand(command, n.url);
  checkFirstLine(command[0]);
  const home = mkdtempSync(join3(tmpdir(), "dryfork-home-"));
  try {
    await writeDevWallet(home);
    const report = join3(home, "guard.txt");
    const env = safeEnvironment(n, home, report);
    const child = spawn(command[0], command.slice(1), { env, stdio: "inherit" });
    const code2 = await new Promise((done, fail) => {
      child.on("error", fail);
      child.on("exit", (c) => done(c ?? 1));
    });
    const lines = existsSync(report) ? readFileSync2(report, "utf8").split("\n").filter(Boolean) : [];
    if (!lines.includes("loaded"))
      console.error(
        "dryfork: this program is not guarded: no Python guard reported in, so it was free to reach any address"
      );
    for (const line of new Set(lines.filter((l) => l !== "loaded"))) console.error(`dryfork: ${line}`);
    return code2;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
var folder, alive, NETWORKS, FALLBACKS, WALLETS, NAMES, PASSWORDS, SIGNERS, isPython, skipsStartup, STARTUP;
var init_run = __esm({
  "cli/src/run.ts"() {
    "use strict";
    init_src();
    init_wrapper();
    init_dev_wallet();
    folder = () => process.env.DRYFORK_RUN ?? join3(homedir2(), ".cache", "dryfork", "run");
    alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e.code === "EPERM";
      }
    };
    NETWORKS = ["--network", "--networks", "--chain", "--url", "--rpc-url", "--extension-bridge", "-n"];
    FALLBACKS = ["--fallback-endpoints", "--archive-endpoints"];
    WALLETS = ["--wallet-path", "-p"];
    NAMES = ["--wallet", "--wallet-name", "--pq-wallet-name", "--wallet-hotkey", "-w", "-H"];
    PASSWORDS = ["--wallet-password-file", "--pq-wallet-password-stdin", "--keychain-password"];
    SIGNERS = ["--signer", "--signer-address", "--extension-browser", "--extension-source"];
    isPython = (program) => /^(python|pypy)[\d.]*(\.exe)?$/.test(basename(program));
    skipsStartup = (args) => {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (!a.startsWith("-") || a === "-" || a.startsWith("--")) return void 0;
        const cut = a.search(/[cmWX]/);
        if (/[SEI]/.test(cut < 0 ? a : a.slice(0, cut))) return a;
        if (/[cm]/.test(a)) return void 0;
        if (/[WX]$/.test(a)) i++;
      }
      return void 0;
    };
    STARTUP = ["../../python/src/dryfork/startup", "../python/src/dryfork/startup"].map((p) => fileURLToPath(new URL(p, import.meta.url))).find(existsSync);
  }
});

// cli/src/snapshots.ts
import { existsSync as existsSync2 } from "node:fs";
import { mkdir as mkdir2, readFile as readFile2, writeFile as writeFile2 } from "node:fs/promises";
import { join as join4 } from "node:path";
async function readSnapshot(folder2) {
  if (!existsSync2(join4(folder2, "manifest.json"))) throw new Usage(`there is no snapshot in ${folder2}`);
  const manifest = JSON.parse(await readFile2(join4(folder2, "manifest.json"), "utf8"));
  return { manifest, snapshot: await openSnapshot(manifest, await readFile2(join4(folder2, "state.bin.gz"))) };
}
async function runOne(text2, netuid, block, guard) {
  const shared2 = { netuid, block, guard };
  if (text2 === CONTROL) {
    const p = await proveEpoch(shared2);
    return `${p.verdict}: ${p.equal} of ${p.entries} values, ${p.movedEqual} of ${p.moved} moved`;
  }
  if (text2 === NODE) {
    const node = await startNode({ guard, netuid, block: block - 1 });
    try {
      const owner = await control(node, "dryfork_delegate", { role: "owner" });
      await control(node, "dryfork_delegate", { role: "validator" });
      const said = [];
      for (const from of ["owner", address((await devKey("Bob")).publicKey), "owner", "owner"]) {
        const call = "adminUtils.sudoSetBondsPenalty";
        const r = await control(node, "dryfork_as", { from, call, args: [netuid, 1] });
        said.push(`${r.block} ${r.error ?? "accepted"}`);
      }
      return `owner ${owner.account}; ${said.join(", ")}`;
    } finally {
      await node.close();
    }
  }
  try {
    const r = await whatIf({ ...shared2, change: parseChange(text2) });
    const moved = r.slots.filter((s) => s.moved);
    const down = moved.filter((s) => s.after < s.before).length;
    return `control ${r.control.equal} of ${r.control.entries}; ${down} slots lose, ${moved.length - down} gain; paid ${r.slots.reduce((n, s) => n + s.after, 0).toFixed(6)} alpha after the change; ${r.send ? `send: ${r.send.status}` : "not a call"}`;
  } catch (e) {
    if (e instanceof ChainRefused || e instanceof NothingToMeasure) return `${e.name}: ${e.message}`;
    throw e;
  }
}
async function buildSnapshot({ netuid, folder: folder2, guard: node, onStep, ...o }) {
  const recorder = new Snapshot({ node });
  const guard = new Guard({ upstream: recorder });
  const { block } = await lastEpoch(guard, netuid, o.block);
  if (o.block !== void 0 && block !== o.block)
    throw new Usage(`subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${block}`);
  const e = await openEpoch({ netuid, block, guard }, onStep);
  const name = await subnetName(e.f, netuid);
  const runs = [];
  for (const text2 of [
    CONTROL,
    ...await offeredChanges(e),
    ...await otherChanges(e),
    ...o.localNode ? [NODE] : []
  ]) {
    const result = await runOne(text2, netuid, block, guard);
    onStep(`${text2}: ${result}`);
    runs.push({ text: text2, result });
  }
  const { manifest, file } = await sealSnapshot(recorder, {
    netuid,
    subnetName: name,
    block,
    blockHash: e.real.hash,
    spec: e.f.spec,
    head: (await finalizedHead(guard)).number,
    runs
  });
  const wrong = await runOffline(manifest, await openSnapshot(manifest, file), onStep);
  if (wrong.length) throw new Error(`the snapshot answers otherwise than the chain: ${wrong.join("; ")}`);
  await mkdir2(folder2, { recursive: true });
  await writeFile2(join4(folder2, "state.bin.gz"), file);
  await writeFile2(join4(folder2, "manifest.json"), `${JSON.stringify(manifest, null, 2)}
`);
  return manifest;
}
async function runOffline(m, snapshot, onStep) {
  const wrong = [];
  for (const { text: text2, result } of m.runs) {
    const guard = new Guard({ upstream: snapshot });
    const again = await runOne(text2, m.netuid, m.block, guard);
    onStep(`network off, ${text2}: ${again === result ? "same answer" : again}`);
    if (again !== result) wrong.push(text2);
  }
  return wrong;
}
async function pullSnapshot(from, folder2) {
  const get2 = async (name) => {
    const r = await fetch(`${from.replace(/\/$/, "")}/${name}`);
    if (!r.ok) throw new Usage(`${from}/${name} answered ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const manifest = JSON.parse(new TextDecoder().decode(await get2("manifest.json")));
  const file = await get2("state.bin.gz");
  await openSnapshot(manifest, file);
  await mkdir2(folder2, { recursive: true });
  await writeFile2(join4(folder2, "state.bin.gz"), file);
  await writeFile2(join4(folder2, "manifest.json"), `${JSON.stringify(manifest, null, 2)}
`);
  return manifest;
}
var CONTROL, NODE, describeSnapshot;
var init_snapshots = __esm({
  "cli/src/snapshots.ts"() {
    "use strict";
    init_src();
    init_dev_wallet();
    init_local_node();
    init_run();
    CONTROL = "unchanged";
    NODE = "local node";
    describeSnapshot = (m) => `subnet ${m.netuid}, epoch of block ${m.block}, runtime ${m.spec}: ${m.keys} values (${m.knownEmpty} known to be empty), ${(m.bytes / 1e6).toFixed(1)} MB, made ${m.builtAt.slice(0, 10)}`;
  }
});

// cli/src/main.ts
var main_exports = {};
__export(main_exports, {
  exitCode: () => exitCode,
  main: () => main,
  reportCode: () => reportCode
});
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { parseArgs } from "node:util";
async function callAs(node, who, [call, ...args], json) {
  if (!call) throw new Usage("as needs a call: dryfork as owner -- adminUtils.sudoSetTempo 114 360");
  const values = args.map((a) => {
    try {
      return /^\d{16,}$/.test(a) ? a : JSON.parse(a);
    } catch {
      return a;
    }
  });
  const r = await control(node, "dryfork_as", { from: who, call, args: values });
  if (json) console.log(JSON.stringify(r, null, 2));
  if (r.error) throw new ChainRefused(`${r.call} from ${r.from}`, r.error);
  if (!json) console.log(`${r.call} from ${r.from} went through in block ${r.block} of the fork.`);
  return 0;
}
async function delegate(node, role, json) {
  const r = await control(node, "dryfork_delegate", {
    role
  });
  const command = r.uid === void 0 ? `dryfork run -- btcli tx set-hyperparameter --netuid ${node.netuid} --name <name> --value <value> -w ${DEV_WALLET} --proxy-for ${r.account} --no-mev-shield` : `dryfork run -- python <your script>   # SetWeights(netuid=${node.netuid}, ..., for_hotkey="${r.account}"), signed by wallet "${DEV_WALLET}"`;
  if (json) console.log(JSON.stringify({ ...r, command }, null, 2));
  else {
    console.log(`Edits we made on the fork:${r.edits.length ? "" : " none, this was in place already"}`);
    for (const e of r.edits) console.log(`  ${e.label}  (${e.name})`);
    console.log(`
Now the test wallet can act for ${r.account}:
  ${command}`);
  }
  return 0;
}
async function up(o) {
  const { at = "latest", ...rest } = o;
  const last = await lastEpoch(o.guard, o.netuid);
  const block = at === "latest" ? last.head : at === "last-epoch" ? last.block - 1 : wholeNumber("at", at);
  const node = await startNode({ ...rest, block });
  const forget = announce(node);
  console.log(`Local node ready: ${node.url}
  A fork of mainnet after block ${node.forkedAt}, runtime ${node.spec}, with its own genesis hash: a signature made here is worth nothing there.
  Edits we made: ${node.edits.map((e) => e.label).join("; ")}

  dryfork run -- btcli subnets list                     btcli and the SDK, unable to reach anything else
  dryfork delegate owner                                let the test wallet act for the owner of subnet ${o.netuid}
  dryfork as owner -- adminUtils.sudoSetTempo ${o.netuid} 360   one call as the owner, without a key

Ctrl+C stops it.`);
  await new Promise((done) => {
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => done());
  });
  forget();
  await node.close();
  return 0;
}
async function snapshotCommand(what, {
  folder: folder2,
  from,
  block,
  netuid,
  guard,
  onStep,
  localNode
}) {
  if (what === "build") {
    const m = await buildSnapshot({ netuid, block, folder: folder2, guard, onStep, localNode });
    console.log(
      `Kept in ${folder2}: ${describeSnapshot(m)}
Its ${m.runs.length} runs give the same answers with the network off.`
    );
    return 0;
  }
  if (what === "pull") {
    if (!from) throw new Usage("snapshot pull needs --from <url>");
    console.log(`Kept in ${folder2}: ${describeSnapshot(await pullSnapshot(from, folder2))}`);
    return 0;
  }
  if (what !== "verify") throw new Usage("snapshot takes build, pull or verify");
  const { manifest, snapshot } = await readSnapshot(folder2);
  const r = await verifySnapshot(snapshot, manifest, guard);
  console.log(
    `${describeSnapshot(manifest)}
Read again from ${guard.endpoint}: ${r.sampled} values picked at random and all ${r.expected} stored after the epoch; ${r.different.length} differ.`
  );
  if (r.different.length) throw new Integrity(`the chain has another value for ${r.different[0]}`);
  return 0;
}
async function main(argv) {
  const cut = argv.indexOf("--");
  const [own, theirs] = cut < 0 ? [argv, []] : [argv.slice(0, cut), argv.slice(cut + 1)];
  const { values, positionals } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      netuid: { type: "string" },
      block: { type: "string" },
      ...Object.fromEntries(CHANGES.map((c) => [c, { type: "string", multiple: true }])),
      "fail-if-loss": { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      row: { type: "string" },
      out: { type: "string" },
      at: { type: "string" },
      port: { type: "string" },
      snapshot: { type: "string" },
      offline: { type: "boolean" },
      "local-node": { type: "boolean" },
      "allow-origin": { type: "string", multiple: true },
      endpoint: { type: "string" },
      json: { type: "boolean" },
      "no-cache": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" }
    }
  });
  if (values.version) {
    console.log(JSON.parse(readFileSync3(PACKAGE, "utf8")).version);
    return 0;
  }
  if (values.help || !positionals.length) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  const [command, second, ...rest] = positionals;
  const kinds = {
    snapshot: 1,
    as: 1,
    delegate: 1,
    up: 0,
    run: 0,
    prove: 0,
    upgrade: 0,
    "what-if": 0
  };
  const takes = Object.hasOwn(kinds, command) ? kinds[command] : -1;
  if (takes < 0 || rest.length || second !== void 0 !== (takes === 1))
    throw new Usage(`unknown command: ${positionals.join(" ")}`);
  if (cut >= 0 && command !== "run" && command !== "as")
    throw new Usage(`${command} takes nothing after "--"`);
  const port = values.port === void 0 ? void 0 : wholeNumber("port", values.port);
  if (command === "run") return runGuarded(theirs, findRunning(port));
  if (command === "as" || command === "delegate") {
    const node2 = findRunning(port);
    return command === "as" ? callAs(node2, second, theirs, values.json) : delegate(node2, second, values.json);
  }
  const listed = command === "prove" && (values.row !== void 0 || values.set !== void 0);
  const rows = listed ? pickRows(proofList(new URL("evidence/", PACKAGE)), {
    ...values.row !== void 0 && { row: values.row },
    ...values.set?.[0] !== void 0 && { set: values.set[0] }
  }) : [];
  const netuid = listed ? 0 : wholeNumber("netuid", values.netuid);
  const limit = lossLimit(values["fail-if-loss"]);
  const change2 = command === "what-if" ? parseChange(changeText(values)) : void 0;
  const versions = command === "upgrade" ? [values.from, values.to].map(release) : [];
  const block = command === "prove" && !listed || values.block !== void 0 ? wholeNumber("block", values.block) : void 0;
  const say = (text2) => console.error(`  ${text2}`);
  const folder2 = values.snapshot ?? fileURLToPath2(new URL(`snapshots/${netuid}/`, PACKAGE));
  const kept = (command === "what-if" || command === "prove") && !listed && (values.offline || values.snapshot) ? await readSnapshot(folder2) : void 0;
  if (kept && (kept.manifest.netuid !== netuid || (block ?? kept.manifest.block) !== kept.manifest.block))
    throw new Usage(`this snapshot holds ${describeSnapshot(kept.manifest)}`);
  if (kept) say(`snapshot: ${describeSnapshot(kept.manifest)}${values.offline ? "; network off" : ""}`);
  const node = new Guard({
    ...values.endpoint && { endpoint: values.endpoint },
    onWait: (s, why) => say(`waiting ${s} s: ${why}`)
  });
  const guard = kept ? new Guard({ upstream: kept.snapshot.over(values.offline ? void 0 : node) }) : node;
  const cache = values["no-cache"] || kept ? void 0 : new DiskCache();
  const shared2 = {
    netuid,
    guard,
    ...cache && { cache },
    onStep: say
  };
  try {
    if (command === "snapshot")
      return await snapshotCommand(second, {
        folder: folder2,
        from: values.from,
        block,
        localNode: values["local-node"],
        ...shared2
      });
    if (command === "up") return await up({ ...shared2, at: values.at, port, origins: values["allow-origin"] });
    if (change2) {
      const at = kept?.manifest.block ?? block;
      const report = await whatIf({ ...shared2, change: change2, ...at !== void 0 && { block: at } });
      console.log(values.json ? JSON.stringify(report, null, 2) : describeReport(report));
      return reportCode(report, limit);
    }
    if (command === "upgrade") {
      const reports = await upgrade({
        ...shared2,
        from: versions[0],
        to: versions[1],
        ...cache && { codes: cache.codes }
      });
      if (values.json) console.log(JSON.stringify(reports, null, 2));
      else console.log(reports.map(describePair).join("\n\n"));
      const codes = reports.map((r) => isPassedOver(r) ? 0 : reportCode(r, limit));
      return codes.includes(4) ? 4 : codes.includes(7) ? 7 : 0;
    }
    if (listed) {
      const done = values.out ? finished(values.out) : /* @__PURE__ */ new Set();
      const { version } = JSON.parse(readFileSync3(PACKAGE, "utf8"));
      let equal = true;
      for (const row of rows.filter((r) => !done.has(r.id))) {
        const line = await runRow(row, { ...shared2, version: process.env.DRYFORK_COMMIT ?? version });
        if (values.out) append(values.out, line);
        console.log(values.json ? JSON.stringify(line) : describeLine(line));
        equal &&= isEqual(line);
      }
      return equal ? 0 : 4;
    }
    const proof = await proveEpoch({ ...shared2, block });
    console.log(values.json ? JSON.stringify(proof, null, 2) : describeProof(proof));
    return proof.verdict === "different" ? 4 : 0;
  } finally {
    await guard.close();
    await node.close();
  }
}
var HELP, PACKAGE, wholeNumber, exitCode, CHANGES, changeText, lossLimit, reportCode, release, describePair;
var init_main = __esm({
  "cli/src/main.ts"() {
    "use strict";
    init_src();
    init_cache();
    init_dev_wallet();
    init_local_node();
    init_proof_list();
    init_run();
    init_snapshots();
    HELP = `dryfork: fork Bittensor with a subnet's real state, change one thing, run the epoch, and read who gains and who loses.

Usage
  dryfork what-if --netuid <n> <change>    run the subnet's last epoch with and without one change
  dryfork upgrade --netuid <n> --from <v> --to <v>
                                           run the last epoch under two releases of the runtime
  dryfork prove --netuid <n> --block <e>   run a past epoch on a fork and compare it with mainnet, byte for byte
  dryfork prove --row <id>                 repeat one row of the published proof list (C1 to C18, 1 to 117)
  dryfork prove --set <C|R|H|J>            repeat a whole group of it

  dryfork up --netuid <n>                  start a local node on a fork, for btcli and the SDK
  dryfork run -- <command>                 run btcli or a script against it, unable to reach anything else
  dryfork as <who> -- <pallet.call> <args> one call on it as any key: owner, uid:12, coldkey:12 or an address
  dryfork delegate <owner|validator|uid:n> let the public test wallet act for the owner, or set a validator's weights

  dryfork snapshot build --netuid <n>      keep everything an epoch reads in one file, and check it with the network off
  dryfork snapshot verify --netuid <n>     read part of a snapshot again from a public node
  dryfork snapshot pull --netuid <n> --from <url>

Changes (one at a time)
  --set <name>=<value>       a setting that acts in the epoch: ${SETTINGS.map((s) => s.name).join(", ")}
  --split <part>=<percent>   ${SPLIT_PARTS.join(", ")}; exactly one part is "rest": --split miner=33,validator=rest
  --silence <slot>           a validator stops setting weights
  --stake <slot>=<+/-TAO>    stake added to or taken from a slot: --stake 12=+100
  --weights <file>           weights of one or more validators, as JSON

Options
  --block <e>           block of a past epoch (what-if: default is the newest finished one)
  --fail-if-loss <p>%   exit 7 when a slot loses more than this
  --json                print the result as JSON
  --out <file>          prove --set: add each row to this file, and pass over rows it already holds
  --offline             what-if, prove: use the snapshot that came with dryfork, and no network
  --snapshot <folder>   the same with another snapshot; without --offline, what it lacks is read from the node
  --local-node          snapshot build: also keep what a local node reads in its first blocks
  --at <block>          up: fork after this block, latest, or last-epoch (the epoch is then the first new block)
  --port <n>            up, run, as, delegate: port of the local node (up: any free one)
  --allow-origin <url>  up: let web pages of this address connect
  --endpoint <url>      archive node to read from (default ${ARCHIVE})
  --no-cache            read everything from the chain again
  -h, --help            show this text
  -v, --version         show the version

dryfork only reads from the real chain. It never signs or sends anything to it.

Exit codes: 0 done, or equal \xB7 1 unexpected error \xB7 2 wrong arguments \xB7 3 node unavailable \xB7 4 differs from mainnet
            5 refused for safety \xB7 6 wrong checksum, a read the snapshot lacks, or a runtime we cannot read
            7 a loss above --fail-if-loss \xB7 8 nothing to measure \xB7 9 the chain refused the change
`;
    PACKAGE = ["../package.json", "../../package.json"].map((p) => new URL(p, import.meta.url)).filter((u) => existsSync3(u) && JSON.parse(readFileSync3(u, "utf8")).name === "dryfork")[0];
    wholeNumber = (name, text2) => {
      if (!text2 || !/^\d+$/.test(text2)) throw new Usage(`--${name} needs a whole number`);
      return Number(text2);
    };
    exitCode = (e) => {
      if (e instanceof Usage || e instanceof NoEpoch || e instanceof NoBlock) return 2;
      if (e?.code?.startsWith("ERR_PARSE_ARGS")) return 2;
      if (e instanceof NodeUnavailable) return 3;
      if (e instanceof RefusedUpstream || e instanceof Unsafe) return 5;
      if (e instanceof OfflineRead || e instanceof Integrity) return 6;
      if (e instanceof NothingToMeasure) return 8;
      if (e instanceof ChainRefused) return 9;
      return 1;
    };
    CHANGES = ["set", "split", "silence", "stake", "weights"];
    changeText = (values) => {
      const given = CHANGES.filter((k) => values[k] !== void 0);
      if (given.length !== 1 || values[given[0]].length !== 1)
        throw new Usage(`what-if needs exactly one change: ${CHANGES.map((c) => `--${c}`).join(", ")}`);
      const kind = given[0];
      const [text2] = values[kind];
      if (kind !== "weights") return `--${kind} ${text2}`;
      if (!existsSync3(text2)) throw new Usage(`--weights: there is no file ${text2}`);
      return `--weights ${readFileSync3(text2, "utf8")}`;
    };
    lossLimit = (text2) => {
      if (text2 === void 0) return void 0;
      const m = /^(\d+(?:\.\d+)?)%?$/.exec(text2);
      if (!m || Number(m[1]) > 100)
        throw new Usage(`--fail-if-loss needs a percent, for example 10%, not "${text2}"`);
      return Number(m[1]);
    };
    reportCode = (r, limit) => {
      if (r.control.misses.length) return 4;
      return limit !== void 0 && overLimit(r, limit).length ? 7 : 0;
    };
    release = (text2, i) => {
      if (text2 === void 0)
        throw new Usage(`upgrade needs --${i ? "to" : "from"}, for example --from v600 --to v601`);
      return parseVersion(text2);
    };
    describePair = (r) => isPassedOver(r) ? `Runtime v${r.from} -> v${r.to}: passed over, ${r.skipped}` : describeReport(r);
  }
});

// cli/src/leave.ts
var leave = (code2) => {
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code2)));
};

// cli/src/bin.ts
process.env.LOG_LEVEL ??= "error";
var { exitCode: exitCode2, main: main2 } = await Promise.resolve().then(() => (init_main(), main_exports));
var code;
try {
  code = await main2(process.argv.slice(2));
} catch (e) {
  code = exitCode2(e);
  console.error(`dryfork: ${e.message}`);
  if (code === 2) console.error('Run "dryfork --help" for usage.');
  if (process.env.DEBUG) console.error(e.stack);
}
leave(code);
