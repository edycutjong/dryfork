#!/usr/bin/env node
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};

// core/src/guard.ts
import { WsProvider } from "@polkadot/rpc-provider";
var ARCHIVE, READ_METHODS, NoBlock, RefusedUpstream, OfflineRead, NodeUnavailable, THROTTLED, GONE, LOST, sleep, MAX_IN_FLIGHT, CALM, MAX_CALM, Guard;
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
    NoBlock = class extends Error {
      name = "NoBlock";
    };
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
    GONE = /state already discarded|unknown ?block|header was not found/i;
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
      /** the upstream holds a part of the state and says so by leaving keys out */
      get partial() {
        return this.#upstream?.partial === true;
      }
      /** what was read and from where, for the line that says what a run cost */
      get cost() {
        return this.#upstream?.saved ? "from the saved state, network off" : `in ${this.requests} requests`;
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
              const name2 = e.key && this.nameOf?.(e.key);
              throw name2 ? new OfflineRead(e.message.replace(e.key, `${name2} (${e.key})`), e.key) : e;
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
      /**
       * One answer does not make a busy node calm: the next pause gets shorter by one step, and one more request may run,
       * only after a whole streak of answers.
       */
      #calm() {
        if (!this.#pauses && this.#limit === MAX_IN_FLIGHT) return;
        if (++this.#answered < this.#calmAfter) return;
        this.#answered = 0;
        if (this.#pauses) this.#pauses--;
        if (this.#limit < MAX_IN_FLIGHT) {
          this.#limit++;
          this.#leave(0);
        }
        if (!this.#pauses && this.#limit === MAX_IN_FLIGHT) this.#calmAfter = CALM / 2;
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
function makeEntry(pallet, name2, parts, hashers, { keyTypeId = null, valueTypeId = null, fallback = null } = {}) {
  const base = mapPrefix(pallet, name2);
  const under = (...values) => u8aToHex(u8aConcat(base, ...values.map((v, i) => HASHERS[hashers[i]](v))));
  return {
    full: `${pallet}.${name2}`,
    pallet,
    name: name2,
    parts,
    prefix: u8aToHex(base),
    keyTypeId,
    valueTypeId,
    fallback,
    under,
    key: (...values) => {
      if (values.length !== parts.length) throw new Error(`${pallet}.${name2} takes ${parts.length} key parts`);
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
    u16le = (n2) => new Uint8Array([n2 & 255, n2 >> 8]);
    u32le = (n2) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n2, true);
      return b;
    };
    u64le = (n2) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setBigUint64(0, BigInt(n2), true);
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
    listOf = (size2, read2) => (raw) => {
      const { view, start, count } = stored(raw);
      return Array.from({ length: count }, (_, i) => read2(view, start + size2 * i));
    };
    u16List = listOf(2, (v, at2) => v.getUint16(at2, true));
    u64List = listOf(8, (v, at2) => v.getBigUint64(at2, true));
    boolList = listOf(1, (v, at2) => v.getUint8(at2) === 1);
    toBig = (h) => !h || h.length <= 2 ? 0n : BigInt(`0x${h.slice(2).match(/../g).reverse().join("")}`);
    compactOf = (n2) => n2 < 64 ? new Uint8Array([n2 << 2]) : n2 < 16384 ? new Uint8Array([(n2 << 2 | 1) & 255, n2 >> 6]) : u32le(n2 * 4 + 2);
    stripLength = (u) => u8aToHex(compactStripLength(u)[1]);
    MECHANISM_STEP = 4096;
    mechanismIndexes = (netuid, mechanisms) => Array.from({ length: Math.max(1, mechanisms) }, (_, m) => netuid + MECHANISM_STEP * m);
    mapPrefix = (pallet, name2) => u8aConcat(xxhashAsU8a(stringToU8a(pallet), 128), xxhashAsU8a(stringToU8a(name2), 128));
  }
});

// core/src/store.ts
var MAP_LENGTH, PAGE, answered, firstAbove, Store;
var init_store = __esm({
  "core/src/store.ts"() {
    "use strict";
    init_guard();
    MAP_LENGTH = 66;
    PAGE = 1e3;
    answered = (got, key2) => {
      const value2 = got.get(key2);
      if (value2 === void 0) throw new Error(`the node left a key out of its answer: ${key2}`);
      return value2;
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
        for (let n2 = MAP_LENGTH; n2 <= key2.length; n2 += 2) {
          const p = key2.slice(0, n2);
          if (this.#prefixes.has(p)) return p;
        }
        return void 0;
      }
      /** every stored key below a prefix that was loaded whole */
      under(prefix) {
        let list3 = this.#prefixes.get(prefix);
        if (!list3) {
          if (!this.#prefixes.has(prefix)) throw new Error(`prefix was never loaded: ${prefix}`);
          list3 = [...this.kv].filter(([k, v]) => v !== null && k.startsWith(prefix)).map(([k]) => k);
          list3.sort();
          this.#prefixes.set(prefix, list3);
        }
        return list3;
      }
      async loadKeys(keys) {
        const todo = [...new Set(keys)].filter((k) => !this.has(k));
        const jobs = [];
        for (let i = 0; i < todo.length; i += PAGE) {
          const part = todo.slice(i, i + PAGE);
          jobs.push(
            this.guard.send("state_queryStorageAt", [part, this.hash]).then((r) => {
              const got = new Map(r[0]?.changes ?? []);
              for (const k of part) {
                if (this.guard.partial && !got.has(k)) continue;
                this.kv.set(k, answered(got, k));
              }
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
          if (!this.kv.has(key2) && this.covering(key2)) return null;
          if (this.kv.get(key2) === void 0)
            throw new OfflineRead(
              this.guard.partial ? `the snapshot does not hold the key ${key2}, and the network is off` : `the value of the key ${key2} was never read, so it is not known`,
              key2
            );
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
        const pick = (list3) => {
          const i = firstAbove(list3, cursor);
          return list3.slice(i, i + count).filter((k) => k.startsWith(prefix));
        };
        const whole3 = this.covering(prefix);
        if (whole3) return pick(this.under(whole3));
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
          const value2 = raw && raw !== DELETED ? raw : null;
          const before = this.changes.get(key2);
          if (before === void 0 || before === null !== (value2 === null))
            this.#sorted.delete(key2.slice(0, MAP_LENGTH));
          this.changes.set(key2, value2);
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
        let at2 = cursor;
        do {
          remote = (await this.store.page(prefix, 1, at2))[0];
          if (remote) at2 = remote;
        } while (remote && this.changes.get(remote) === null);
        const candidates = [remote, this.#ownNext(prefix, cursor), best].filter((k) => k !== void 0);
        return candidates.sort()[0];
      }
      async getKeysPaged(prefix, count, cursor) {
        const out = [];
        let at2 = !cursor || cursor === "0x" ? prefix : cursor;
        while (out.length < count) {
          const key2 = await this.findNextKey(prefix, at2);
          if (!key2) break;
          out.push(key2);
          at2 = key2;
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
async function ask(f, block, method, args) {
  try {
    return await block.call(method, args);
  } catch (e) {
    throw readFailure(f, e) ?? e;
  }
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
    has: (name2) => entries.has(name2.includes(".") ? name2 : `SubtensorModule.${name2}`),
    entry: (name2) => {
      const e = entries.get(name2.includes(".") ? name2 : `SubtensorModule.${name2}`);
      if (!e) throw new Error(`this runtime has no storage called ${name2}`);
      return e;
    }
  };
}
async function buildBlock(f, parent, { like, transactions = [] } = {}) {
  const number = parent.number + 1;
  const read2 = async (name2) => {
    const v = await parent.layer.get(f.entry(name2).key());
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
var StoreProvider, blockOn, readFailure, stored2, effective, placeholderHash, AURA_LOG, applied;
var init_engine = __esm({
  "core/src/engine.ts"() {
    "use strict";
    init_guard();
    init_keys();
    init_layer();
    init_store();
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
    blockOn = (f, layer, number = f.block, hash = f.hash) => new Block(f.chain, number, hash, f.base, {
      header: void 0,
      extrinsics: [],
      storage: layer
    });
    readFailure = (f, e) => {
      const text2 = String(e?.message ?? e);
      return f.store.failures.findLast((x) => x === e || x.message !== "" && text2.includes(x.message));
    };
    stored2 = async (layer, key2) => {
      const v = await layer.get(key2);
      return !v || v === "Deleted" ? null : v;
    };
    effective = async (f, layer, name2, ...parts) => {
      const e = f.entry(name2);
      return await stored2(layer, e.key(...parts)) ?? e.fallback;
    };
    placeholderHash = (n2) => `0x${n2.toString(16).padStart(64, "0")}`;
    AURA_LOG = "0x06";
    applied = (outcome2) => outcome2.startsWith("0x00");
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
  const r = await ask(f, blockOn(f, during), "BlockBuilder_apply_extrinsic", [tx]);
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
      const { section, name: name2 } = f.registry.findMetaError(e.asModule);
      return `${section}.${name2}`;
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
  const clean2 = `--${m[1]} ${body}`;
  if (m[1] === "set") return parseSetting(clean2, body);
  if (m[1] === "split") return parseSplit(clean2, body);
  if (m[1] === "stake") return parseStake(clean2, body);
  if (m[1] === "weights") return parseWeights(clean2, body);
  return { kind: "silence", text: clean2, uid: parseSlot("--silence", body) };
}
var SPLIT_PARTS, bad, oneOf, onOff, whole, list, pair, setting, ALL, VALIDATORS, SETTINGS, NOT_IN_AN_EPOCH, parseSetting, parseSplit, parseSlot, parseStake, parseWeights;
var init_change = __esm({
  "core/src/change.ts"() {
    "use strict";
    init_errors();
    SPLIT_PARTS = ["burn", "recycle", "owner", "validator", "miner"];
    bad = (name2, accepts, text2) => new Usage(`${name2} takes ${accepts}, not "${text2}"`);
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
    setting = (name2, call, entry, timer, moves, accepts, parse, more = {}) => ({
      name: name2,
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
      const at2 = body.indexOf("=");
      if (at2 < 1) throw new Usage(`--set needs name=value, not "${body}"`);
      const name2 = body.slice(0, at2).trim();
      const typed = body.slice(at2 + 1).trim();
      const found = SETTINGS.find((s) => s.name === name2);
      if (!found) {
        const why = Object.hasOwn(NOT_IN_AN_EPOCH, name2) ? NOT_IN_AN_EPOCH[name2] : void 0;
        if (why) throw new NothingToMeasure(`${name2} cannot be measured in one epoch: ${why}`);
        throw new Usage(`unknown setting "${name2}". Known: ${SETTINGS.map((s) => s.name).join(", ")}`);
      }
      const value2 = found.parse(typed);
      if (value2 === void 0) throw bad(name2, found.accepts, typed);
      return { kind: "setting", text: text2, setting: found, value: value2 };
    };
    parseSplit = (text2, body) => {
      const parts = {};
      for (const item of body.split(",")) {
        const [name2, share, more] = item.split("=").map((t) => t.trim());
        if (!SPLIT_PARTS.includes(name2) || !share || more !== void 0)
          throw new Usage(`--split takes ${SPLIT_PARTS.join(", ")} with a percent each, not "${item}"`);
        if (parts[name2] !== void 0) throw new Usage(`--split names ${name2} twice`);
        if (share !== "rest" && !(/^\d+(\.\d{1,6})?$/.test(share) && Number(share) <= 100))
          throw new Usage(`${name2} needs a percent from 0 to 100 or "rest", not "${share}"`);
        parts[name2] = share === "rest" ? "rest" : Number(share);
      }
      if (Object.values(parts).filter((p) => p === "rest").length !== 1)
        throw new Usage('exactly one part of --split must be "rest", so that the shares add up');
      return { kind: "split", text: text2, parts };
    };
    parseSlot = (name2, text2) => {
      const uid = whole(text2);
      if (uid === void 0 || uid > 65535) throw new Usage(`${name2} needs a slot number, not "${text2}"`);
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
        const slot = (n2) => Number.isInteger(n2) && n2 >= 0 && n2 <= 65535;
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
  const pots2 = {};
  for (const [pot, name2] of Object.entries(POT_ENTRIES))
    pots2[pot] = f.has(name2) ? toBig(await stored2(layer, f.entry(name2).key(u16le(netuid)))) : 0n;
  return pots2;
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
function divideAgain(pots2, old, next) {
  const untouched = old.miner + old.owner;
  let total = 0n;
  if (untouched >= READABLE) total = (pots2.miner + pots2.owner) * ONE / untouched;
  else if (old.validator >= READABLE) total = (pots2.validator + pots2.root) * ONE / old.validator;
  if (total === 0n)
    throw new NothingToMeasure("the split in force fills no pot, so there is nothing to divide again");
  if (pots2.validator === 0n && old.validator > 0n && pots2.root > 0n && next.validator !== old.validator)
    throw new NothingToMeasure(
      "root took the validators' whole share in this epoch, so its full part cannot be read from the pots"
    );
  const validator = pots2.validator + total * next.validator / ONE - total * old.validator / ONE;
  if (validator < 0n)
    throw new NothingToMeasure("the validators' new share would not cover the part root took in this epoch");
  return {
    total,
    pots: {
      miner: total * next.miner / ONE,
      owner: total * next.owner / ONE,
      validator,
      root: pots2.root,
      gamma: pots2.gamma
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
var ONE, POT_ENTRIES, partsOf, percentOf, READABLE, potEdits, hex, FILL_TOLERANCE;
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
    READABLE = ONE / 1000n;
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
async function settingCall(f, layer, netuid, setting2, value2) {
  const call = (await admin(f, setting2.call))(netuid, ...setting2.args(value2));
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
    for (let cursor = prefix; ; ) {
      const page = await layer.getKeysPaged(prefix, 1e3, cursor);
      out.push(...page);
      if (page.length < 1e3) break;
      cursor = page.at(-1);
    }
  }
  return out;
}
function withoutSender(raw, who2) {
  const u = hexToU8a3(raw);
  let [o, count] = compactAt(u, 0);
  const keep = [];
  const total = count;
  for (; count > 0; count--) {
    const from = o;
    const [start, length] = compactAt(u, o + 40);
    o = start + length + 8;
    if (u8aToHex3(u.subarray(from, from + 32)) !== who2) keep.push(u.subarray(from, o));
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
async function applyChange(b, netuid, change2, { epochBlock = b.f.block + 1, now = b.f.block, dividePots = true } = {}) {
  const { f } = b;
  if (change2.kind === "setting") {
    const { setting: setting2, value: value2 } = change2;
    const { from, call, timer } = await settingCall(f, b.changed, netuid, setting2, value2);
    const waiting = setting2.name === "epoch_consensus" ? await hiddenWeights(f, b.changed, netuid) : [];
    const lift = [...timersOf(f, netuid, timer), ...b.putAside];
    await b.callOnChanged(
      change2.text,
      { from, call, lift },
      () => waiting.length ? "The mode cannot change while hidden weights wait to be revealed, and some always wait on a subnet with commit-reveal on; mainnet would refuse this call too" : `Accepted values: ${setting2.accepts}`
    );
    return;
  }
  if (change2.kind === "split") return applySplit(b, netuid, change2, dividePots);
  if (change2.kind === "silence") return void await applySilence(b, netuid, change2, epochBlock);
  if (change2.kind === "stake") return void await applyStake(b, netuid, change2);
  for (const row of change2.rows) await applyWeights(b, netuid, row, now);
}
async function applySplit(b, netuid, change2, dividePots) {
  const { f } = b;
  const { split: old, gamma } = await readSplit(f, b.changed, netuid);
  const next = newSplit(old, gamma, change2.parts);
  const { from, call, timer } = await splitCall(f, b.changed, netuid, next);
  const send = () => b.callOnChanged(change2.text, { from, call, lift: timersOf(f, netuid, timer) });
  if (!dividePots) {
    const pots2 = await readPots(f, b.changed, netuid);
    return { old, next, before: pots2, after: pots2, wrote: await send() };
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
  for (const { pot, key: key2, value: value2 } of potEdits(f, netuid, before, after))
    await b.applyToChanged(`${pot} pot, divided again by the new split`, key2, value2);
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
    (await ask(f, blockOn(f, b.changed), "SwapRuntimeApi_current_alpha_price", [u8aToHex3(u16le(netuid))])).result
  );
  if (price === 0n) throw new NothingToMeasure(`subnet ${netuid} has no price for its alpha`);
  await b.callOnChanged(
    change2.text,
    { from: cold, call: tx.removeStake(hotkey, netuid, (-change2.rao * RAO / price).toString()) },
    () => `The stake is taken from the coldkey of slot ${change2.uid} itself`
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
  const list3 = Object.entries(row.weights).map(([uid, share]) => [Number(uid), Math.round(share / top * 65535)]).filter(([, w]) => w > 0).sort((x, y) => x[0] - y[0]);
  for (const [uid] of list3) await hotkeyOf(f, b.changed, netuid, uid);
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
        list3.map(([uid]) => uid),
        list3.map(([, w]) => w),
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
  const value2 = u8aToHex3(
    u8aConcat3(compactOf(list3.length), ...list3.flatMap(([uid, w]) => [u16le(uid), u16le(w)]))
  );
  const clock = f.entry("LastUpdate").key(u16le(index));
  const updated = u64List(await stored2(b.changed, clock));
  updated[validator] = BigInt(now);
  await b.applyToChanged(
    `validator ${validator} active now, as after sending weights`,
    clock,
    u8aToHex3(u8aConcat3(compactOf(updated.length), ...updated.map((v) => u64le(v))))
  );
  await b.applyToChanged(`${text2}, written directly because this subnet hides weights first`, rowKey, value2);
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
var ALICE, RAO, MECHANISM_EMISSION, ZERO, TIMELOCKED, Branches, changesNothing, enumKey, admin, timersOf, hotkeyOf;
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
      async applyToBoth(label, key2, value2) {
        this.edits.push(await editOf(this.f, this.control, label, key2, value2, "both"));
        this.control = this.control.fork([[key2, value2]]);
        this.changed = this.changed.fork([[key2, value2]]);
      }
      async applyToChanged(label, key2, value2) {
        this.edits.push(await editOf(this.f, this.changed, label, key2, value2, "changed"));
        this.changed = this.changed.fork([[key2, value2]]);
      }
      /** a call from any address, on the changed side, with some entries put aside while it runs */
      async callOnChanged(what, { from, call, lift = [] }, hint) {
        for (const { label, key: key2, value: value2 } of lift) {
          const edit = await editOf(this.f, this.changed, label, key2, value2, "one call");
          if (edit.before !== edit.after) this.edits.push(edit);
        }
        const { error, wrote } = await applyCall(this.f, this.changed, {
          from,
          call,
          lift: lift.map(({ key: key2, value: value2 }) => [key2, value2])
        });
        if (error) throw new ChainRefused(what, error, hint?.(error));
        const lifted = new Map(lift.map(({ key: key2, value: value2 }) => [key2, value2]));
        const kept = wrote.filter(([k, v]) => !(lifted.has(k) && lifted.get(k) === v));
        for (const [key2, value2] of kept)
          this.wrote.push({
            label: what,
            name: storageName(this.f, key2),
            key: key2,
            before: await stored2(this.changed, key2),
            after: value2,
            branch: "changed"
          });
        this.changed = this.changed.fork(kept);
        return kept;
      }
    };
    changesNothing = (f, wrote) => wrote.filter((w) => w.name.startsWith("SubtensorModule.") && !w.name.endsWith("LastRateLimitedBlock")).every((w) => (w.before ?? f.entries.get(w.name)?.fallback ?? null) === w.after);
    enumKey = (f, netuid, name2) => {
      const e = f.entry("LastRateLimitedBlock");
      const type = f.registry.createLookupType(e.keyTypeId);
      return e.key(f.registry.createType(type, { OwnerHyperparamUpdate: [netuid, name2] }).toU8a());
    };
    admin = async (f, name2) => {
      const call = (await f.base.meta).tx.adminUtils?.[name2];
      if (!call) throw new Usage(`runtime ${f.spec} has no call adminUtils.${name2}`);
      return call;
    };
    timersOf = (f, netuid, timer) => [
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
async function lastEpoch(guard, netuid, at2) {
  const finalized = at2 === void 0 ? await finalizedHead(guard) : void 0;
  const head = finalized?.number ?? at2;
  const hash = finalized?.hash ?? await guard.send("chain_getBlockHash", [head]);
  if (!hash) throw new NoBlock(`block ${head} does not exist yet`);
  const [exists, ran] = [key("NetworksAdded", netuid), key("LastMechansimStepBlock", netuid)];
  const got = await readAt(guard, hash, [exists, ran]);
  if (netuid === 0 || got.get(exists) !== "0x01") {
    const all = (await subnets(guard, hash)).filter((n2) => n2 > 0);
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
    init_errors();
    init_guard();
    init_keys();
    key = (name2, netuid) => u8aToHex4(mapPrefix("SubtensorModule", name2)) + (netuid === void 0 ? "" : u8aToHex4(u16le(netuid)).slice(2));
    plainText = (text2, max = 60) => {
      const clean2 = [...text2].filter((c) => !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(c)).join("").replace(/:(?=:)/g, ": ").trim();
      return clean2.length > max ? `${clean2.slice(0, max - 1)}\u2026` : clean2;
    };
  }
});

// core/src/pay.ts
import { hexToU8a as hexToU8a4 } from "@polkadot/util";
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
      const cold = h && await stored2(after, f.entry("Owner").key(hexToU8a4(h)));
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
  for (const { event } of f.registry.createType("Vec<EventRecord>", hexToU8a4(events ?? "0x00"))) {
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
  for (const [name2, part] of [
    ["AlphaDividendsPerSubnet", "own"],
    ["RootAlphaDividendsPerSubnet", "root"]
  ]) {
    const prefix = f.entry(name2).under(sub);
    let cursor = prefix;
    for (; ; ) {
      const page = await after.getKeysPaged(prefix, 256, cursor);
      for (const key2 of page) {
        const hotkey = `0x${key2.slice(-64)}`;
        const net = toBig(await stored2(after, key2));
        if (net === 0n) continue;
        const rate = toBig(await effective(f, before, "Delegates", hexToU8a4(hotkey)));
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
  const pots2 = await readPots(f, before, netuid);
  const { split } = await readSplit(f, before, netuid);
  const out = toBig(await stored2(after, f.entry("SubnetAlphaOutEmission").key(u16le(netuid))));
  const miners = pots2.miner + out * split.miner / ONE;
  const validators = pots2.validator + pots2.root + out * split.validator / ONE;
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
    sum = (list3) => list3.reduce((a, b) => a + b, 0n);
    minerPart = (s) => sum(s.miner);
    paidTo = (s) => (s.ownersSlot ? 0n : minerPart(s)) + s.own + s.root + s.take;
    validatorsTotal = (p) => p.own + p.root + p.take + p.outside;
    alpha = (rao) => Number(rao) / 1e9;
    totalPaid = (p) => alpha(p.miners + p.withheld + validatorsTotal(p));
  }
});

// core/src/loader.ts
import { hexToU8a as hexToU8a5, stringToU8a as stringToU8a3, u8aConcat as u8aConcat4, u8aToHex as u8aToHex5 } from "@polkadot/util";
async function loadNextBlock(f, { layer = f.layer, block = f.block, netuids } = {}) {
  const { store } = f;
  const all = [...f.entries.values(), ...f.spec < SHARES_MOVED ? BEFORE_V2 : []];
  store.onMiss ??= slotsTogether(f);
  const next = block + 1;
  const at2 = (key2) => {
    const own2 = layer.changes.get(key2);
    return own2 !== void 0 ? own2 : store.kv.get(key2) ?? null;
  };
  const value2 = (name2, ...parts) => f.has(name2) ? at2(f.entry(name2).key(...parts)) : null;
  const num = (name2, netuid) => toNumber(value2(name2, u16le(netuid)));
  const under = (prefix) => {
    const keys = store.under(prefix).filter((k) => !layer.changes.has(k));
    for (const [k, v] of layer.changes) if (v !== null && k.startsWith(prefix)) keys.push(k);
    return keys.sort();
  };
  await store.loadPrefix(f.entry("NetworksAdded").prefix);
  const live = under(f.entry("NetworksAdded").prefix).filter((k) => at2(k) === "0x01").map((k) => toNumber(`0x${k.slice(-4)}`)).sort((a, b) => a - b);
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
      const data = hexToU8a5(at2(key2));
      const view = new DataView(data.buffer, data.byteOffset, data.length);
      let [o, count] = compactAt(data, 0);
      for (; count > 0; count--) {
        const who2 = u8aToHex5(data.subarray(o, o + ACCOUNT));
        const [start, length] = compactAt(data, o + ACCOUNT + 8);
        o = start + length;
        commits.push({ netuid: index % MECHANISM_STEP, epoch, who: who2, round: view.getBigUint64(o, true) });
        o += 8;
      }
    }
  }
  const pulse = (round) => f.has("Drand.Pulses") && round >= 0 ? [f.entry("Drand.Pulses").key(u64le(round))] : [];
  await store.loadKeys(commits.flatMap((c) => pulse(c.round)));
  const revealers = /* @__PURE__ */ new Map();
  for (const c of commits) {
    const wait = value2("RevealPeriodEpochs", u16le(c.netuid)) ? num("RevealPeriodEpochs", c.netuid) : 1;
    const current = num("SubnetEpochIndex", c.netuid) + (due.includes(c.netuid) || epochDue(c.netuid) ? 1 : 0);
    if (c.epoch !== current - wait || !pulse(c.round).some((k) => at2(k))) continue;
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
  const pairKey = (e, who2, i) => e.parts[0] === "acct" ? e.key(who2, u16le(i)) : e.key(u16le(i), who2);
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
        const who2 = hexToU8a5(h);
        for (const e of perAccountAndSubnet) keys.push(pairKey(e, who2, i), pairKey(e, who2, 0));
        for (const e of perAccount) keys.push(e.key(who2));
        for (const e of perStake) keys.push(stakeKey(e, who2, ESCROW, 0));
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
    if (due.includes(i)) for (const k of under(f.entry("Keys").under(u16le(i)))) set.add(at2(k));
    hotkeys.set(i, set);
  }
  await loadPeople((i) => hotkeys.get(i));
  const relatives = (i) => {
    const out = /* @__PURE__ */ new Set();
    for (const h of hotkeys.get(i)) {
      for (const name2 of ["ParentKeys", "ChildKeys"]) {
        const v = value2(name2, hexToU8a5(h), u16le(i));
        if (!v) continue;
        const data = hexToU8a5(v);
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
    const owner = value2("SubnetOwner", u16le(i));
    const ownerHotkey = value2("SubnetOwnerHotkey", u16le(i));
    if (owner && ownerHotkey) {
      out.add(owner).add(ownerHotkey);
      stakes.push([ownerHotkey, owner, i]);
    }
    for (const h of hotkeys.get(i)) {
      const cold = value2("Owner", hexToU8a5(h));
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
        const target = netuid === i && value2("AutoStakeDestination", hexToU8a5(cold), u16le(i));
        if (!target) continue;
        out.add(target);
        stakes.push([target, cold, i]);
      }
      return out;
    });
  }
  await store.loadKeys([
    ...stakes.flatMap(([hot, cold, i]) => perStake.map((e) => stakeKey(e, hexToU8a5(hot), hexToU8a5(cold), i))),
    ...live.map((i) => f.entry("System.Account").key(subnetAccount(i)))
  ]);
  if (f.has("PendingBasketDeposits")) {
    const e = f.entry("PendingBasketDeposits");
    const cursor = value2("PendingBasketFlushCursor");
    const from = cursor ? stripLength(hexToU8a5(cursor)) : e.prefix;
    const turn2 = under(e.prefix).find((k) => k > from);
    if (turn2) {
      const who2 = hexToU8a5(`0x${turn2.slice(MAP_LENGTH + 32, MAP_LENGTH + 96)}`);
      await store.loadKeys([
        ...everySubnet.flatMap((i) => perAccountAndSubnet.map((p) => pairKey(p, who2, i))),
        ...perAccount.map((p) => p.key(who2)),
        ...everySubnet.flatMap((i) => perStake.map((p) => stakeKey(p, who2, ESCROW, i)))
      ]);
      const escrow = perStake.filter((p) => p.parts[2] === "net");
      await Promise.all(escrow.map((p) => store.loadPrefix(p.under(who2, ESCROW))));
    }
  }
  const sweep = value2("AlphaV2MapLastKey");
  if (sweep && f.has("AlphaV2")) {
    const data = hexToU8a5(sweep);
    if (data[0] === 1) {
      const keys = await store.loadRange(f.entry("AlphaV2").prefix, stripLength(data.subarray(1)));
      const onRoot = keys.slice(0, 200).filter((k) => k.endsWith("0000"));
      if (f.has("StakingColdkeys")) {
        await store.loadKeys(
          onRoot.map((k) => f.entry("StakingColdkeys").key(hexToU8a5(`0x${k.slice(-68, -4)}`)))
        );
      }
    }
  }
  const lastRound = toNumber(value2("Drand.LastStoredRound"));
  const oldestRound = toNumber(value2("Drand.OldestStoredRound"));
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
      const [who2, i] = e.parts[0] === "acct" ? [rest.slice(-68, -4), rest.slice(-4)] : [rest.slice(-64), rest.slice(0, 4)];
      const netuid = toNumber(`0x${i}`);
      await store.loadKeys([
        ...everySubnet.map((n2) => pairKey(e, hexToU8a5(`0x${who2}`), n2)),
        ...[...cohort(netuid)].map((h) => pairKey(e, hexToU8a5(h), netuid))
      ]);
    } else if (perAccount.includes(e)) {
      await store.loadKeys([
        ...perAccount.map((p) => p.key(hexToU8a5(`0x${rest.slice(-64)}`))),
        ...people().map((h) => e.key(hexToU8a5(h)))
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
        else accounts.push(hexToU8a5(`0x${text2.slice(-64)}`));
      }
      const [hot, cold] = accounts;
      await store.loadKeys([
        ...perStake.flatMap((p) => everySubnet.map((n2) => stakeKey(p, hot, cold, n2))),
        ...perStake.flatMap((p) => [...cohort(netuid)].map((h) => stakeKey(p, hexToU8a5(h), cold, netuid)))
      ]);
    }
  };
  return { live, due, revealing };
}
function named(value2, accounts, subnets2, name2 = "") {
  if (!value2 || typeof value2 !== "object") return;
  if (value2.section && value2.method && value2.argsEntries) {
    for (const [arg, inner] of value2.argsEntries) named(inner, accounts, subnets2, arg);
    return;
  }
  const type = value2.toRawType?.() ?? "";
  if (type === "AccountId") accounts.add(value2.toHex());
  else if (type === "u16" && /netuid/i.test(name2)) subnets2.add(value2.toNumber());
  else if (type.startsWith('{"_enum"')) named(value2.value, accounts, subnets2, name2);
  else if (value2.isSome) named(value2.unwrap(), accounts, subnets2, name2);
  else if (Array.isArray(value2) && value2.length <= 1e3)
    for (const inner of value2) named(inner, accounts, subnets2, name2);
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
      const who2 = hexToU8a5(h);
      return [
        ...ofOne.map((e) => e.key(who2)),
        ...[...subnets2].flatMap(
          (n2) => ofPair.map((e) => e.parts[0] === "acct" ? e.key(who2, u16le(n2)) : e.key(u16le(n2), who2))
        )
      ];
    })
  );
  await store.loadKeys([...about(), ...births.map((b) => f.entry("System.BlockHash").key(u32le(b)))]);
  for (const { people } of calls)
    for (const h of [...people]) {
      const cold = store.kv.get(f.entry("Owner").key(hexToU8a5(h)));
      if (cold) people.add(cold);
    }
  const stakes = calls.filter(({ people }) => people.size <= FEW).flatMap(
    ({ people, subnets: subnets2 }) => [...people].flatMap(
      (a) => [...people].flatMap(
        (b) => [...subnets2].flatMap(
          (n2) => ofStake.map((e) => {
            const two = [a, b];
            return e.key(...e.parts.map((p) => p === "net" ? u16le(n2) : hexToU8a5(two.shift())));
          })
        )
      )
    )
  );
  await store.loadKeys([...about(), ...stakes]);
  const slots = new Set(calls.flatMap(({ subnets: subnets2 }) => [...subnets2]).filter((n2) => n2 > 0));
  await Promise.all([...slots].map((n2) => store.loadPrefix(f.entry("Keys").under(u16le(n2)))));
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
  const subnets2 = store.under(f.entry("NetworksAdded").prefix).map((k) => hexToU8a5(`0x${k.slice(-4)}`));
  const together = slotsTogether(f);
  store.onMiss = async (key2) => {
    const e = f.byPrefix.get(key2.slice(0, MAP_LENGTH));
    if (e && bySubnet(e)) await store.loadKeys(subnets2.map((n2) => e.key(n2)));
    await together(key2);
  };
}
var SMALL_MAPS, WALKED, UNLISTED, SHARES_MOVED, BLAKE, PLAIN, BEFORE_V2, ACCOUNT, palletAccount, ESCROW, subnetAccount, PULSE_WINDOW, slotsTogether, FEW;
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
    SHARES_MOVED = 490;
    [BLAKE, PLAIN] = ["Blake2_128Concat", "Identity"];
    BEFORE_V2 = [
      makeEntry("SubtensorModule", "Alpha", ["acct", "acct", "net"], [BLAKE, BLAKE, PLAIN]),
      makeEntry("SubtensorModule", "TotalHotkeyShares", ["acct", "net"], [BLAKE, PLAIN])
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
    slotsTogether = ({ byPrefix, store }) => async (key2) => {
      const e = byPrefix.get(key2.slice(0, MAP_LENGTH));
      if (e?.parts.length === 2 && ["net", "mech"].includes(e.parts[0]) && e.parts[1] === "u16")
        await store.loadPrefix(key2.slice(0, MAP_LENGTH + 4));
    };
    FEW = 8;
  }
});

// core/src/names.ts
function checkNames(f, names, { event = true } = {}) {
  const absent = [];
  const gone = [];
  for (const name2 of new Set(names)) {
    if (f.entries.has(`SubtensorModule.${name2}`)) continue;
    if (f.spec <= (ABSENT_UP_TO[name2] ?? 0)) absent.push(name2);
    else gone.push(name2);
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
    hasEvent = (registry, name2) => registry.metadata.pallets.some(
      (p) => p.name.toString() === "SubtensorModule" && p.events.isSome && registry.lookup.getSiType(p.events.unwrap().type).def.asVariant.variants.some((v) => v.name.toString() === name2)
    );
  }
});

// core/src/results.ts
import { hexToU8a as hexToU8a6 } from "@polkadot/util";
async function compareEpoch(f, netuid, built, mainnetHash) {
  const after = new Reader(f.guard, mainnetHash);
  const before = f.store;
  const fork = (key2) => stored2(built.layer, key2);
  const sub = u16le(netuid);
  const single = async (name2) => f.has(name2) ? before.get(f.entry(name2).key(sub)) : null;
  const mechanisms = toNumber(await single("MechanismCountCurrent")) || 1;
  const list3 = [];
  const absent = checkNames(f, COMPARED, { event: false });
  const hotkeys = /* @__PURE__ */ new Set();
  const each = (names, fn) => Promise.all(
    names.flatMap((name2) => {
      if (!f.has(name2)) return [];
      const indexes = f.entry(name2).parts[0] === "mech" ? mechanismIndexes(netuid, mechanisms) : [netuid];
      return indexes.map((i) => fn(name2, i));
    })
  );
  await each(
    RESULT_SET.slots,
    (name2, i) => void list3.push({ name: name2, key: f.entry(name2).key(u16le(i)), clock: false })
  );
  await each(
    RESULT_SET.clocks,
    (name2, i) => void list3.push({ name: name2, key: f.entry(name2).key(u16le(i)), clock: true })
  );
  await each([...RESULT_SET.matrices, ...RESULT_SET.payouts], async (name2, i) => {
    const prefix = f.entry(name2).under(u16le(i));
    const keys = new Set(await after.keysUnder(prefix));
    const map = prefix.slice(0, MAP_LENGTH);
    for (let k = await built.layer.findNextKey(map, prefix); k?.startsWith(prefix); k = await built.layer.findNextKey(map, k)) {
      keys.add(k);
    }
    for (const key2 of keys) {
      list3.push({ name: name2, key: key2, clock: false });
      if (name2.endsWith("DividendsPerSubnet")) hotkeys.add(`0x${key2.slice(-64)}`);
    }
  });
  const owner = await single("SubnetOwnerHotkey");
  if (owner) hotkeys.add(owner);
  for (let uid = 0; uid < toNumber(await single("SubnetworkN")); uid++) {
    const h = await fork(f.entry("Keys").key(sub, u16le(uid)));
    if (h) hotkeys.add(h);
  }
  for (const h of hotkeys) {
    list3.push({
      name: "TotalHotkeyAlpha",
      key: f.entry("TotalHotkeyAlpha").key(hexToU8a6(h), sub),
      clock: false
    });
  }
  const events = f.entry("System.Events").key();
  const wrote = writtenKeys(built);
  const sinceEpoch = f.entry("BlocksSinceLastStep").key(sub);
  await after.load([...list3.map((x) => x.key), ...wrote, events, sinceEpoch]);
  await before.loadKeys(list3.map((x) => x.key));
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
  for (const { name: name2, key: key2, clock } of list3) {
    const ours2 = await fork(key2);
    const theirs2 = after.get(key2);
    count(ours2 === theirs2, !clock && theirs2 !== await before.get(key2), {
      name: name2,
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
    const name2 = f.byPrefix.get(key2.slice(0, MAP_LENGTH))?.full ?? key2;
    out.differing[name2] = (out.differing[name2] ?? 0) + 1;
  }
  return out;
}
var RESULT_SET, COMPARED, READ_NAMES, MINER_PAY, Reader, minerPay, writtenKeys, compareBlock;
var init_results = __esm({
  "core/src/results.ts"() {
    "use strict";
    init_engine();
    init_guard();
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
            for (const k of part) {
              if (this.guard.partial && !got.has(k))
                throw new OfflineRead(`the snapshot does not hold the key ${k}`, k);
              this.#kv.set(k, answered(got, k));
            }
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
    compareBlock = (f, built, mainnetHash) => compareWritten(f, built, new Reader(f.guard, mainnetHash));
  }
});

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
  onStep?.(`loaded ${f.store.kv.size} values ${guard.cost}`);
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
      notApplied: again.outcomes.flatMap((outcome2, i) => {
        if (applied(outcome2)) return [];
        const { method } = f.registry.createType("Extrinsic", real.extrinsics[i + 1]);
        return [`${method.section}.${method.method}: ${outcome2}`];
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
  const { built, control: control2 } = await keeping(f, cache, onStep, async () => {
    const built2 = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: e.real });
    onStep?.(`built block ${block}: ${built2.diff.size} values written`);
    return { built: built2, control: await checkControl(e, f.layer, built2, onStep) };
  });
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
    real_cases_default = {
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
      mechanism_split: {
        cases: 6,
        equal: 6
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
      text: `In ${c2.equal} of the ${c2.cases} real split changes that could be scored, mainnet's next full pots for miners, for the owner, and for validators with root were within 1% of what this rule gives (largest difference ${(c2.worstPercent ?? 0).toFixed(3)}%). This check compares numbers mainnet recorded; the result itself is an epoch run on the fork.`,
      cases: c2.cases,
      equal: c2.equal
    };
  }
  const { name: name2 } = change2.setting;
  const id = name2 === "epoch_consensus" ? `${name2}=${change2.value === "Null" ? "null" : "yuma"}` : name2;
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
var MOVED_PERCENT, MOVED_ALPHA, movedFloor, DUST;
var init_report_types = __esm({
  "core/src/report-types.ts"() {
    "use strict";
    MOVED_PERCENT = 1;
    MOVED_ALPHA = 1e-3;
    movedFloor = (r) => r.tempo && r.pot.blocks < r.pot.of ? MOVED_ALPHA * r.pot.blocks / r.pot.of : MOVED_ALPHA;
    DUST = 1e-6;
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
    for (const n2 of t.notApplied) lines.push(`    not applied: ${n2}`);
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
    return `Do not act on this report: ${r.tempo ? "the epoch it starts after" : "its unchanged side"} does not equal mainnet. Run "npx github:edycutjong/dryfork prove" on this epoch to see which values differ.`;
  if (r.change.inForce) return "This is already in force: there is nothing to send.";
  const lost = losers(report);
  const heavy = overLimit(report, 10);
  const little = slightly(report, "down");
  const act = whatToDo(report);
  if (heavy.length) return `${plural(heavy.length, "slot")} would lose more than 10%. ${act}`;
  if (lost.length) return `${plural(lost.length, "slot")} would lose, none more than 10%. ${act}`;
  if (little.length)
    return `${plural(little.length, "slot")} would lose, each less than ${MOVED_PERCENT}%. ${act}`;
  if (winners(report).length || slightly(report, "up").length)
    return `No slot would lose pay in this epoch.${refusedNow(report) || (r.kind === "upgrade" ? " Watch the first epoch after the release all the same." : " Check that the gains are the ones you meant before you send it.")}`;
  if (r.kind === "upgrade")
    return potsMoved(r).length ? `No slot moved in this epoch, but the new runtime fills the pots differently (${potsMoved(r).join(", ")}). Watch the first epochs after the release: they will pay other amounts.` : "No change: no slot moved, and the pots fill as before. Nothing to do before this release.";
  return r.change.moves === "validators only" ? "No slot moved in this epoch. This setting can only move validators and may need more epochs: run it on another epoch before you rely on it." : `No slot moved in this epoch. To see one that does, try: npx github:edycutjong/dryfork what-if --netuid ${r.netuid} --split miner=33,validator=rest`;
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
  const { totals: t, pot } = r;
  const partly = potNotFull(r);
  const whole3 = t.miners.before + t.withheld.before + t.validators.before + t.owner.before;
  const share = (n2) => `${(100 * n2 / (whole3 || 1)).toFixed(2)}%`;
  const pay = partly ? share : amount;
  const unit = partly ? "of the pay" : "alpha";
  const pays = (w) => `${pay(w.before)} -> ${pay(w.after)}`;
  const slots = (title, list3) => {
    out.push(`${title} (${list3.length})`);
    for (const s of list3.slice(0, max))
      out.push(
        `  slot ${String(s.uid).padStart(4)}  ${s.role.join("+").padEnd(15)} ${pay(s.before).padStart(9)} -> ${pay(s.after).padStart(9)} ${unit}  ${percentText(s, partly).padStart(8)}`
      );
    if (list3.length > max) out.push(`  and ${list3.length - max} more: use --json for all of them`);
    if (!list3.length) out.push("  nobody");
    out.push("");
  };
  slots("Lose", down);
  slots("Gain", up2);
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
      `mainnet's own ${pot.blocks} blocks${pot.blocks < pot.of ? `, fewer than a tempo of ${pot.of}` : ""}${pot.dividedAgain ? ", divided again by the new split: this one step is dryfork's own rule, the epoch after it is the chain's" : ""}`
    );
  }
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
  if (r.tempo) {
    line("unchanged", "no mainnet check in this mode");
    line("last epoch", `block ${r.tempo.startedAfter}, run again: ${controlText(r.control)}`);
  } else line("unchanged", controlText(r.control));
  line("changed", r.change.realCase.text);
  if (THROUGH_BONDS.has(settingName(r.change.text))) line("one epoch", ONE_STEP);
  line("edits we made", r.edits.length ? "" : "none");
  for (const e of r.edits) out.push(`    [${e.branch}] ${e.label}: ${e.name} ${shown(e.before, e.after)}`);
  if (r.send) line("sending it", r.send.text);
  else if (r.change.sender === "root") line("sending it", "an owner cannot send this: only root can");
  line("took", `${r.timing.seconds.toFixed(1)} s, ${plural(r.timing.requests, "read request")}`);
  out.push("", `Next: ${r.next}`);
  return out.join("\n");
}
var plural, amount, potNotFull, percentText, byAlpha, losers, winners, slightly, THROUGH_BONDS, ONE_STEP, settingName, overLimit, potsMoved, refusedNow, whatToDo, shown;
var init_report = __esm({
  "core/src/report.ts"() {
    "use strict";
    init_report_types();
    plural = (n2, word) => `${n2} ${word}${n2 === 1 ? "" : "s"}`;
    amount = (n2) => n2 > 0 && n2 < 1e-4 ? "<0.0001" : n2 >= 100 ? n2.toFixed(1) : n2 >= 1 ? n2.toFixed(2) : n2.toFixed(4);
    potNotFull = (r) => r.tempo !== void 0 && r.pot.blocks < r.pot.of;
    percentText = (s, sharesOnly = false) => s.pct !== null && s.pct >= 1e3 && s.before < 1 && !sharesOnly ? `+${amount(s.after - s.before)} alpha` : s.pct === null ? s.after > 0 ? "new" : "0%" : s.pct >= 1e3 ? `x${(1 + s.pct / 100).toFixed(1)}` : `${s.pct > 0 ? "+" : ""}${s.pct.toFixed(1)}%`;
    byAlpha = (a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before);
    losers = (r) => r.slots.filter((s) => s.moved && s.after < s.before).sort(byAlpha);
    winners = (r) => r.slots.filter((s) => s.moved && s.after > s.before).sort(byAlpha);
    slightly = (r, way) => r.slots.filter(
      (s) => !s.moved && Math.max(s.before, s.after) >= movedFloor(r) && (way === "down" ? s.before - s.after : s.after - s.before) > DUST
    );
    THROUGH_BONDS = /* @__PURE__ */ new Set([
      "yuma3_enabled",
      "liquid_alpha_enabled",
      "liquid_alpha_consensus_mode",
      "alpha_values",
      "bonds_moving_avg",
      "bonds_penalty"
    ]);
    ONE_STEP = "It works through bonds, which move one step an epoch: this is the first epoch after it, not where pay settles.";
    settingName = (text2) => /^--set[ =](\w+)=/.exec(text2)?.[1] ?? "";
    overLimit = (r, limit) => [...losers(r), ...slightly(r, "down")].filter((s) => s.pct !== null && s.pct < -limit);
    potsMoved = (r) => {
      if (!r.fill) return [];
      const { control: control2, changed } = r.fill;
      return Object.keys(control2).filter((p) => {
        const most = Math.max(control2[p], changed[p]);
        return most > 0 && Math.abs(control2[p] - changed[p]) / most >= 1e-4;
      });
    };
    refusedNow = (r) => r.send?.status === "refused" ? ' But mainnet would refuse this call today: see "sending it".' : "";
    whatToDo = (r) => {
      if (r.kind === "upgrade") return "Tell them before the next release.";
      if (r.change.sender === "root")
        return "Only root can make this change: take these numbers to whoever decides it.";
      if (r.change.sender === null) return "Talk to them before anybody does this.";
      return refusedNow(r).trim() || "Tell them before you send this.";
    };
    shown = (before, after) => {
      const [a, b] = [before ?? "", after ?? ""];
      let same = 0;
      while (same < a.length && a[same] === b[same]) same++;
      const from = same > 32 ? same - 8 & ~1 : 0;
      const cut = (v) => v === null ? "nothing" : `${from ? `(${from / 2 - 1} bytes)...` : ""}${v.slice(from, from + 40)}${v.length > from + 40 ? "..." : ""}`;
      return `${cut(before)} -> ${cut(after)}`;
    };
  }
});

// core/src/send.ts
import { u8aToHex as u8aToHex6 } from "@polkadot/util";
async function sendableFrom(guard, sibling, netuid, change2, at2) {
  if (change2.kind !== "split" && change2.kind !== "setting") return null;
  if (change2.kind === "setting" && change2.setting.sender === "root") return null;
  const head = at2 ?? (await finalizedHead(guard)).number;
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
  const num = async (name2, ...parts) => toNumber(await effective(f, f.layer, name2, ...parts));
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
  const at2 = (b, more = []) => f.layer.fork([
    [f.entry("LastEpochBlock").key(sub), u8aToHex6(u64le(epochBefore(schedule, b)))],
    [f.entry("BlocksSinceLastStep").key(sub), u8aToHex6(u64le(b - epochBefore(schedule, b)))],
    [f.entry("PendingEpochAt").key(sub), null],
    [f.entry("System.Number").key(), u8aToHex6(u32le(b))],
    ...more
  ]);
  const answer = async (b, more) => (await applyCall(f, at2(b, more), { from: owner.from, call: owner.call })).error;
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
  for (const name2 of SLOT_LISTS) {
    if (!f.has(name2)) continue;
    const e = f.entry(name2);
    if (e.parts[0] !== "mech") perSubnet[lower(name2)] = u16List(await stored2(after, e.key(u16le(netuid))));
    else
      for (const [m, i] of mechanismIndexes(netuid, mechanisms).entries())
        perMechanism[m][lower(name2)] = u16List(await stored2(after, e.key(u16le(i))));
  }
  for (const name2 of SLOT_FLAGS)
    if (f.has(name2)) perSubnet[lower(name2)] = boolList(await stored2(after, f.entry(name2).key(u16le(netuid))));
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
    if (x.hotkey !== y.hotkey)
      throw new NothingToMeasure(
        `slot ${uid} holds another key after the change, so gains and losses cannot be compared slot by slot`
      );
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
    const pct2 = percent(before, after);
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
      pct: pct2,
      moved: large && before !== after && (pct2 === null || Math.abs(pct2) >= MOVED_PERCENT),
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
async function baseReport({ e, a, b, branches, control: control2, split, fill, partly = false }) {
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
  const { comparison: _, alone: __, ...check } = control2;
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
  const sending = o.send === false ? Promise.resolve(null) : whenToSend(guard, f, netuid, change2, last.head);
  try {
    const branches = new Branches(f);
    const split = await applyChange(branches, netuid, change2);
    onStep?.(`the change waits on a second copy: ${change2.text}`);
    const a = await runEpoch(e, f, branches.control);
    onStep?.(`ran the epoch of block ${last.block} unchanged`);
    const control2 = await checkControl(e, branches.control, a.built, onStep);
    onStep?.(`unchanged side: ${control2.equal} of ${control2.entries} values equal mainnet's`);
    o.onChecked?.(control2);
    const b = await runEpoch(e, f, branches.changed);
    onStep?.("ran it again with the change");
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
        inForce: change2.kind === "split" ? sameSplit(split) : change2.kind === "setting" && changesNothing(f, branches.wrote),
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
var SLOT_LISTS, SLOT_FLAGS, lower, both, percent, potsAlpha, sameSplit, whenToSend;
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
    lower = (name2) => name2[0].toLowerCase() + name2.slice(1);
    both = (a, b, uid) => Object.fromEntries(
      [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].map((name2) => [
        name2,
        { before: a[name2]?.[uid] ?? null, after: b[name2]?.[uid] ?? null }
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
    sameSplit = ({ old, next }) => SPLIT_PARTS.every((p) => (old[p] > next[p] ? old[p] - next[p] : next[p] - old[p]) < ONE / 1000000n);
    whenToSend = (guard, f, netuid, change2, head) => sendableFrom(guard, f, netuid, change2).catch(
      (err) => ({
        status: "unconfirmed",
        source: "node",
        head,
        fromBlock: null,
        wait: null,
        text: `We could not confirm when you may send this: ${plainText(String(err.message), 160)}`
      })
    );
  }
});

// core/src/facts.ts
import { hexToU8a as hexToU8a8 } from "@polkadot/util";
var init_facts = __esm({
  "core/src/facts.ts"() {
    "use strict";
    init_change();
    init_engine();
    init_errors();
    init_keys();
    init_pay();
    init_pots();
    init_whatif();
  }
});

// core/src/offered.ts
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
      const value2 = call.args[1].toJSON();
      const typed = typeof value2 === "boolean" ? value2 ? "on" : "off" : String(value2).toLowerCase();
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
    lift: timersOf(early, netuid, owner.timer).map(({ key: key2, value: value2 }) => [key2, value2])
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
  const at2 = f.entry(setting2.entry).key(u16le(netuid));
  const was = row.changed ? row.before : await stored2(early.layer, at2);
  const became = row.changed ? row.after : new Map(learned.wrote).get(at2);
  if (became === void 0) throw new Integrity(`the owner's call did not write ${setting2.entry}`);
  if (await stored2(start, at2) !== was)
    throw new Integrity(`after the put-back ${setting2.entry} is not what it was before the owner's call`);
  const b = new Branches(f, start);
  const hidden = consensus ? await hiddenWeights(f, start, netuid) : [];
  b.putAside = hidden.map((key2) => ({ label: "hidden weights sent after the real call", key: key2, value: null }));
  await (o.change ?? applyChange)(b, netuid, change2);
  if (!o.change && await stored2(b.changed, at2) !== became)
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
    sides: { without, withIt },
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
      const found = SETTINGS.find((s) => s.timer === row.setting || !s.timer && s.entry === row.setting);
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
  if (!r.ok) throw new NodeUnavailable(`GitHub answered ${r.status} for ${what}`);
  return r;
}
async function releasesBetween(from, to, fetcher = fetch) {
  const found = /* @__PURE__ */ new Set();
  for (let page = 1; page <= 10; page++) {
    const list3 = await (await get(`${API}?per_page=100&page=${page}`, "list", fetcher)).json();
    for (const { tag_name } of list3) if (/^v\d+$/.test(tag_name)) found.add(Number(tag_name.slice(1)));
    if (list3.length < 100 || Math.min(...found) <= from) break;
  }
  for (const v of [from, to]) if (!found.has(v)) throw new Usage(`there is no release v${v}: see ${RELEASES}`);
  if (from >= to) throw new Usage(`--from must be older than --to: v${from} is not older than v${to}`);
  return [...found].filter((v) => v >= from && v <= to).sort((a, b) => a - b);
}
async function manifestOf(at2, name2, fetcher) {
  const r = await fetcher(`${at2}/upgrade-manifest.json`);
  if (r.status !== 404) {
    if (!r.ok) throw new NodeUnavailable(`GitHub answered ${r.status} for ${name2}`);
    const m = await r.json();
    return {
      spec: m.spec_version,
      sha256: String(m.wasm_sha256 ?? ""),
      proposed: Number(m.proposal?.blockHeight ?? 0)
    };
  }
  const [live, digest] = await Promise.all(
    ["deployment.json", "subtensor-digest.json"].map(
      async (f) => (await get(`${at2}/${f}`, name2, fetcher)).json()
    )
  );
  return {
    spec: live.spec_version,
    sha256: String(digest.sha256 ?? ""),
    // a few blocks earlier, so that the search for the first block starts under the version before
    proposed: Math.max(0, Number(live.first_mainnet_block ?? 0) - 5)
  };
}
async function fetchRelease(spec, { cache, fetcher = fetch } = {}) {
  const name2 = `v${spec}`;
  const at2 = `${RELEASES}/download/${name2}`;
  const named2 = await manifestOf(at2, name2, fetcher);
  const expected = named2.sha256.replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(expected) || named2.spec !== spec)
    throw new Integrity(`the manifest of release ${name2} does not name its runtime`);
  let code2 = await cache?.load(expected);
  if (!code2) {
    code2 = new Uint8Array(await (await get(`${at2}/subtensor.wasm`, name2, fetcher)).arrayBuffer());
    const actual = await sha256(code2);
    if (actual !== expected)
      throw new Integrity(
        `release ${name2} has another checksum than its manifest: ${actual}, not ${expected}`
      );
    await cache?.save(expected, code2);
  }
  return {
    spec,
    sha256: expected,
    proposed: named2.proposed,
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
    init_guard();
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

// core/src/replay.ts
async function replayBlock({
  block,
  guard = new Guard(),
  cache,
  onStep
}) {
  const started = Date.now();
  const f = await openFork({ block: block - 1, guard, ...cache && { cache } });
  onStep?.(`forked mainnet at block ${block - 1}, runtime ${f.spec}`);
  const { real, due, built } = await keeping(f, cache, onStep, async () => {
    const real2 = await mainnetBlock(guard, block);
    const { due: due2 } = await loadNextBlock(f);
    const own = real2.extrinsics.slice(1);
    await loadForTransactions(f, own);
    onStep?.(`loaded ${f.store.kv.size} values ${guard.cost}`);
    const parent = { number: f.block, hash: f.hash, layer: f.layer };
    return { real: real2, due: due2, built: await buildBlock(f, parent, { like: real2, transactions: own }) };
  });
  onStep?.(`built block ${block}: ${built.diff.size} values written`);
  const wrote = await compareBlock(f, built, real.hash);
  await cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  return {
    block,
    mainnetHash: real.hash,
    spec: f.spec,
    epochs: due,
    transactions: {
      inBlock: built.outcomes.length,
      applied: built.outcomes.filter(applied).length,
      notApplied: built.outcomes.flatMap((outcome2, i) => {
        if (applied(outcome2)) return [];
        const { method } = f.registry.createType("Extrinsic", real.extrinsics[i + 1]);
        return [`${method.section}.${method.method}: ${outcome2}`];
      })
    },
    wrote,
    seconds: (Date.now() - started) / 1e3,
    requests: guard.requests,
    throttled: guard.throttled
  };
}
function describeReplay(r) {
  const { inBlock, applied: ran, notApplied } = r.transactions;
  const kinds = /* @__PURE__ */ new Map();
  for (const n2 of notApplied) kinds.set(n2, (kinds.get(n2) ?? 0) + 1);
  return [
    `Block ${r.block}, built again under runtime ${r.spec} with its own transactions`,
    `  equal        ${r.wrote.equal} of the ${r.wrote.keys} values the fork wrote are the same bytes on mainnet`,
    ...Object.entries(r.wrote.differing).map(([name2, k]) => `    differs: ${name2}${k > 1 ? ` (${k})` : ""}`),
    `  transactions ${ran} of ${inBlock} applied`,
    ...[...kinds].map(([name2, k]) => `    not applied: ${name2}${k > 1 ? ` (${k})` : ""}`),
    `  epochs       ${r.epochs.length ? `of subnet ${r.epochs.join(" and ")}` : "none in this block"}`,
    `  mainnet      ${r.mainnetHash}`,
    `  took         ${r.seconds.toFixed(1)} s, ${r.requests} read requests, ${r.throttled} throttled`
  ].join("\n");
}
var init_replay = __esm({
  "core/src/replay.ts"() {
    "use strict";
    init_engine();
    init_guard();
    init_loader();
    init_prove();
    init_results();
  }
});

// core/src/snapshot.ts
import { hexToU8a as hexToU8a9, u8aToHex as u8aToHex8 } from "@polkadot/util";
function pack(s) {
  const w = new Writer();
  w.bytes(text.encode(FORMAT));
  w.bytes(text.encode(JSON.stringify([...s.answers])));
  const codes = [...new Set([...s.states.values()].map((x) => x.kv.get(RUNTIME_CODE)).filter((c) => !!c))];
  w.number(codes.length);
  for (const c of codes) w.bytes(hexToU8a9(c));
  w.number(s.states.size);
  for (const [hash, state] of s.states) {
    w.bytes(hexToU8a9(hash));
    w.bytes(text.encode(JSON.stringify(state.spans)));
    w.number(codes.indexOf(state.kv.get(RUNTIME_CODE) ?? "") + 1);
    const keys = [...state.kv.keys(), ...state.bare].filter((k) => k !== RUNTIME_CODE).sort();
    w.number(keys.length);
    let last = new Uint8Array();
    for (const k of keys) {
      const u = hexToU8a9(k);
      const n2 = shared(last, u);
      w.number(n2);
      w.bytes(u.subarray(n2));
      last = u;
    }
    for (const k of keys) {
      const v = state.kv.get(k);
      if (v === void 0) w.number(bare);
      else if (v === null) w.number(empty);
      else {
        w.number(2);
        w.bytes(hexToU8a9(v));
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
      const n2 = r.number();
      const rest = r.bytes();
      const u = new Uint8Array(n2 + rest.length);
      u.set(last.subarray(0, n2));
      u.set(rest, n2);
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
  const code2 = [...s.states.values()].map((x) => x.kv.get(RUNTIME_CODE)).find((c) => !!c);
  return {
    file,
    manifest: {
      version: 1,
      ...facts,
      wasmSha256: code2 ? await sha256Hex(hexToU8a9(code2)) : "",
      builtAt: (/* @__PURE__ */ new Date()).toISOString(),
      keys: values.length,
      knownEmpty: values.filter((v) => v === null).length,
      prefixes: [...s.states.values()].reduce((n2, x) => n2 + x.spans.length, 0),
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
async function addRuntime(m, s, wasm) {
  if (m.wasmSha256 && await sha256Hex(wasm) !== m.wasmSha256)
    throw new Integrity(`the runtime file for spec ${m.spec} is not the one this snapshot was made with`);
  const code2 = u8aToHex8(wasm);
  for (const [hash, state] of s.states)
    if (hash !== m.blockHash && !state.kv.has(RUNTIME_CODE)) state.kv.set(RUNTIME_CODE, code2);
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
  const picked = [...all];
  const size2 = Math.min(sample, picked.length);
  for (let i = 0; i < size2; i++) {
    const j = i + Math.floor(random() * (picked.length - i));
    [picked[i], picked[j]] = [picked[j], picked[i]];
  }
  picked.length = size2;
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
      /** a trimmed file, used with no node: keys it lacks are left out of an answer for many keys */
      partial = false;
      get saved() {
        return !this.#node;
      }
      constructor({ node, live = false } = {}) {
        this.#node = node;
        this.#live = live;
      }
      /** the same content, in front of a node: what it lacks is read there */
      over(node, live = true) {
        const s = new _Snapshot({ ...node && { node }, live });
        s.partial = this.partial && !node;
        for (const [k, v] of this.states) s.states.set(k, v);
        for (const [k, v] of this.answers) s.answers.set(k, v);
        return s;
      }
      /**
       * Forget what nobody read, to make a smaller file. A span says "what I do not list in here is empty", so inside one
       * every stored value has to stay, and only the empty ones may go. Outside a span a forgotten key is unknown again, so
       * it is read from the node or refused offline: never answered as empty.
       */
      prune(hash, read2) {
        const s = this.states.get(hash);
        if (!s) return;
        for (const [key2, value2] of s.kv) {
          if (read2.has(key2) || key2 === RUNTIME_CODE) continue;
          const inSpan = s.spans.some(([from, to]) => from < key2 && key2 <= to);
          if (!inSpan || value2 === null) s.kv.delete(key2);
        }
        s.sorted = void 0;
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
          const from = cursor && cursor > prefix ? cursor : prefix;
          if (!from.startsWith(prefix)) return [];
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
        const leave2 = this.partial && !this.#node && method === "state_queryStorageAt";
        if (lacking.length && !leave2) {
          const r = await this.#ask("state_queryStorageAt", [lacking, hash], `the key ${lacking[0]}`, lacking[0]);
          const got = new Map(r[0]?.changes ?? []);
          for (const k of lacking) {
            if (!got.has(k)) continue;
            s.kv.set(k, got.get(k));
            s.bare.delete(k);
          }
          s.sorted = void 0;
        }
        if (method === "state_getStorage") {
          const v = this.#value(s, p[0]);
          if (v === void 0) throw new OfflineRead(`no answer holds the key ${p[0]}`, p[0]);
          return v;
        }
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
      number(n2) {
        this.#parts.push(compactOf(n2));
      }
      done() {
        const out = new Uint8Array(this.#parts.reduce((n2, p) => n2 + p.length, 0));
        let at2 = 0;
        for (const p of this.#parts) {
          out.set(p, at2);
          at2 += p.length;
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
        const [after, n2] = compactAt(this.#u, this.#at);
        this.#at = after;
        return n2;
      }
      bytes() {
        const n2 = this.number();
        this.#at += n2;
        return this.#u.subarray(this.#at - n2, this.#at);
      }
    };
    FORMAT = "dryfork snapshot 1";
    shared = (a, b) => {
      const n2 = Math.min(a.length, b.length);
      let i = 0;
      while (i < n2 && a[i] === b[i]) i++;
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

// core/src/tempo.ts
async function fellSilent(f, netuid, was, is) {
  const sub = u16le(netuid);
  const list3 = async (layer, name2) => boolList(await stored2(layer, f.entry(name2).key(sub)));
  const [active, still] = [await list3(was, "Active"), await list3(is, "Active")];
  const permits = await list3(was, "ValidatorPermit");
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
  const { netuid, change: change2, guard = new Guard(), cache, onStep } = o;
  const last = await lastEpoch(guard, netuid, o.block);
  if (o.block !== void 0 && last.block !== o.block)
    throw new NoEpoch(
      `subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${last.block}`
    );
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep);
  const { f, real } = e;
  const sub = u16le(netuid);
  const keep = () => cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`));
  const sending = o.send === false ? Promise.resolve(null) : whenToSend(guard, f, netuid, change2, last.head);
  try {
    const tempo = toNumber(await effective(f, f.layer, "Tempo", sub));
    const blocks = o.blocks ?? Math.min(DEFAULT_BLOCKS, tempo);
    if (!Number.isInteger(blocks) || blocks < 1 || blocks > tempo)
      throw new Usage(`--blocks takes 1 to ${tempo}: subnet ${netuid} runs its epoch every ${tempo} blocks`);
    const from = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: real });
    const control2 = await checkControl(e, f.layer, from, onStep);
    onStep?.(`the epoch this starts after: ${control2.equal} of ${control2.entries} values equal mainnet's`);
    const branches = new Branches(f, from.layer);
    const epochBlock = last.block + blocks;
    const early = blocks < tempo;
    if (early)
      await branches.applyToBoth(
        `epoch asked for in block ${epochBlock}, before its time`,
        f.entry("PendingEpochAt").key(sub),
        `0x${[...u64le(epochBlock)].map((b2) => b2.toString(16).padStart(2, "0")).join("")}`
      );
    const split = await applyChange(branches, netuid, change2, {
      epochBlock,
      now: last.block,
      dividePots: false
    });
    onStep?.(`change is in place after block ${last.block}: ${change2.text}`);
    const tip2 = (layer) => ({ number: last.block, hash: real.hash, layer });
    const tips = [tip2(branches.control), tip2(branches.changed)];
    const starts = [branches.control, branches.changed];
    const built = [];
    const ran = f.entry("LastMechansimStepBlock").key(sub);
    const did = async (b2) => toNumber(await stored2(b2.layer, ran)) === b2.number;
    for (let i = 1; ; i++) {
      await loadNextBlock(f, { layer: tips[0].layer, block: tips[0].number });
      for (const [side2, at2] of tips.entries()) {
        starts[side2] = at2.layer;
        const b2 = await buildBlock(f, at2);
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
    const base = await baseReport({ e, a, b, branches, control: control2, split, partly: true });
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
        kind: change2.kind,
        text: change2.text,
        moves: change2.kind === "setting" ? change2.setting.moves : "miners and validators",
        sender: change2.kind === "setting" ? change2.setting.sender : change2.kind === "split" ? "owner" : null,
        inForce: split ? sameSplit(split) : change2.kind === "setting" && changesNothing(f, branches.wrote),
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
var DEFAULT_BLOCKS, PUT_OFF, KEEP_EVERY;
var init_tempo = __esm({
  "core/src/tempo.ts"() {
    "use strict";
    init_apply();
    init_engine();
    init_epochs();
    init_errors();
    init_guard();
    init_keys();
    init_loader();
    init_pay();
    init_prove();
    init_report();
    init_whatif();
    DEFAULT_BLOCKS = 36;
    PUT_OFF = 5;
    KEEP_EVERY = 10;
  }
});

// core/src/upgrade.ts
import { hexToU8a as hexToU8a10, u8aToHex as u8aToHex9 } from "@polkadot/util";
async function recordedVersion(f, layer) {
  const raw = await stored2(layer, f.entry("System.LastRuntimeUpgrade").key());
  return raw ? compactAt(hexToU8a10(raw), 0)[1] : 0;
}
async function migrationsRunning(f, layer) {
  const names = [...f.entries.values()].filter((e) => !e.parts.length && /Migration$/.test(e.name));
  const held = await Promise.all(names.map(async (e) => await stored2(layer, e.key()) ? e.full : null));
  return held.filter((n2) => n2 !== null);
}
async function comparePair(o, from, to, head) {
  const started = Date.now();
  const { netuid, guard, cache, onStep } = o;
  const release2 = "spec" in to ? to : null;
  const live = release2 ? await liveSince(guard, release2, head) : null;
  const last = await lastEpoch(guard, netuid, live ?? head);
  if (from && release2 && await versionAt(guard, last.block - 1) !== from.spec)
    return {
      from: from.spec,
      to: release2.spec,
      skipped: `subnet ${netuid} had no epoch while v${from.spec} was live`
    };
  if (release2) onStep?.(`v${release2.spec} ${live ? `went live after block ${live}` : "is not live yet"}`);
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep);
  const { f } = e;
  try {
    const chain = await codeHash(f);
    if (from && chain !== from.sha256)
      throw new Integrity(`mainnet ran ${chain} as v${from.spec}, not the released ${from.sha256}`);
    const before = from?.spec ?? f.spec;
    const next = await withRuntime(f, release2 ? release2.code : u8aToHex9(to.code));
    if (release2 && next.spec !== release2.spec)
      throw new Integrity(`release v${release2.spec} calls itself ${next.spec}`);
    const higher = next.spec > before;
    const given = release2 ? release2.sha256 : await sha256(to.code);
    const runs = await codeHash(next);
    if (runs !== given) throw new Integrity(`the changed side holds runtime ${runs}, not ${given}`);
    if (!release2) {
      if (!higher && !o.noMigrations)
        throw new Usage(
          `${to.name} calls itself version ${next.spec}, not higher than the chain's ${before}: the chain would skip its migrations. Raise spec_version, or pass --no-migrations to run it as it is`
        );
      if (higher && o.noMigrations)
        throw new Usage(
          `${to.name} has a higher version, ${next.spec}: the chain runs its migrations whatever we say, so leave out --no-migrations`
        );
    }
    checkNames(next, READ_NAMES);
    await loadNextBlock(next);
    const branches = new Branches(f);
    const a = await runEpoch(e, f, branches.control);
    const b = await runEpoch(e, next, next.layer);
    const theirs = release2 ? `v${next.spec}` : `your build (v${next.spec})`;
    onStep?.(`ran the epoch of block ${last.block} under v${before} and ${theirs}`);
    const recorded = await recordedVersion(next, b.built.layer);
    if (higher && recorded !== next.spec)
      throw new Error(`the changed side recorded version ${recorded} after the block, not ${next.spec}`);
    const control2 = await checkControl(e, branches.control, a.built, onStep);
    onStep?.(`v${before} side: ${control2.equal} of ${control2.entries} values equal mainnet's`);
    await loadNextBlock(f, { layer: a.built.layer, block: last.block });
    const fill = {
      control: await fillOfNextBlock(f, a.built, netuid),
      changed: await fillOfNextBlock(next, b.built, netuid)
    };
    const running = await migrationsRunning(next, b.built.layer);
    const report = {
      ...await baseReport({ e, a, b, branches, control: control2, fill }),
      kind: "upgrade",
      runtime: { spec: before, sha256: chain, source: from ? "release" : "chain", migrations: "none" },
      upgradedTo: {
        spec: next.spec,
        sha256: runs,
        source: release2 ? "release" : "file",
        migrations: !higher ? "skipped" : running.length ? "still running" : "run"
      },
      change: {
        kind: "runtime",
        text: release2 ? `runtime v${before} -> v${next.spec}` : `runtime v${before} -> your build, not a release (v${next.spec})`,
        moves: "miners and validators",
        sender: null,
        wrote: [],
        realCase: {
          source: "none",
          text: release2 ? `Mainnet never ran this epoch under v${next.spec}, so only the v${before} side is checked.` : `Your build, not a release: there is no manifest to check it against, and only the v${before} side is checked.`,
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
  if (o.wasm) {
    if (o.from !== void 0 || o.to !== void 0)
      throw new Usage("--wasm takes the place of --from and --to: the control runs the block's own runtime");
    const head2 = o.block ?? (await finalizedHead(guard)).number;
    return [await comparePair({ ...o, guard }, null, o.wasm, head2)];
  }
  if (o.from === void 0 || o.to === void 0) throw new Usage("upgrade needs --from and --to, or --wasm");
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

// node_modules/@noble/hashes/esm/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function anumber(n2) {
  if (!Number.isSafeInteger(n2) || n2 < 0)
    throw new Error("positive integer expected, got " + n2);
}
function abytes(b, ...lengths) {
  if (!isBytes(b))
    throw new Error("Uint8Array expected");
  if (lengths.length > 0 && !lengths.includes(b.length))
    throw new Error("Uint8Array expected of length " + lengths + ", got length=" + b.length);
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput(out, instance) {
  abytes(out);
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
function u32(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function byteSwap(word) {
  return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
}
function byteSwap32(arr) {
  for (let i = 0; i < arr.length; i++) {
    arr[i] = byteSwap(arr[i]);
  }
  return arr;
}
function utf8ToBytes(str) {
  if (typeof str !== "string")
    throw new Error("string expected");
  return new Uint8Array(new TextEncoder().encode(str));
}
function toBytes(data) {
  if (typeof data === "string")
    data = utf8ToBytes(data);
  abytes(data);
  return data;
}
function createOptHasher(hashCons) {
  const hashC = (msg, opts) => hashCons(opts).update(toBytes(msg)).digest();
  const tmp = hashCons({});
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = (opts) => hashCons(opts);
  return hashC;
}
var isLE, swap8IfBE, swap32IfBE, Hash;
var init_utils = __esm({
  "node_modules/@noble/hashes/esm/utils.js"() {
    isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
    swap8IfBE = isLE ? (n2) => n2 : (n2) => byteSwap(n2);
    swap32IfBE = isLE ? (u) => u : byteSwap32;
    Hash = class {
    };
  }
});

// node_modules/@noble/hashes/esm/_blake.js
var BSIGMA;
var init_blake = __esm({
  "node_modules/@noble/hashes/esm/_blake.js"() {
    BSIGMA = /* @__PURE__ */ Uint8Array.from([
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      14,
      10,
      4,
      8,
      9,
      15,
      13,
      6,
      1,
      12,
      0,
      2,
      11,
      7,
      5,
      3,
      11,
      8,
      12,
      0,
      5,
      2,
      15,
      13,
      10,
      14,
      3,
      6,
      7,
      1,
      9,
      4,
      7,
      9,
      3,
      1,
      13,
      12,
      11,
      14,
      2,
      6,
      5,
      10,
      4,
      0,
      15,
      8,
      9,
      0,
      5,
      7,
      2,
      4,
      10,
      15,
      14,
      1,
      11,
      12,
      6,
      8,
      3,
      13,
      2,
      12,
      6,
      10,
      0,
      11,
      8,
      3,
      4,
      13,
      7,
      5,
      15,
      14,
      1,
      9,
      12,
      5,
      1,
      15,
      14,
      13,
      4,
      10,
      0,
      7,
      6,
      3,
      9,
      2,
      8,
      11,
      13,
      11,
      7,
      14,
      12,
      1,
      3,
      9,
      5,
      0,
      15,
      4,
      8,
      6,
      2,
      10,
      6,
      15,
      14,
      9,
      11,
      3,
      0,
      8,
      12,
      2,
      13,
      7,
      1,
      4,
      10,
      5,
      10,
      2,
      8,
      4,
      7,
      6,
      1,
      5,
      15,
      11,
      9,
      14,
      3,
      12,
      13,
      0,
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      14,
      10,
      4,
      8,
      9,
      15,
      13,
      6,
      1,
      12,
      0,
      2,
      11,
      7,
      5,
      3,
      // Blake1, unused in others
      11,
      8,
      12,
      0,
      5,
      2,
      15,
      13,
      10,
      14,
      3,
      6,
      7,
      1,
      9,
      4,
      7,
      9,
      3,
      1,
      13,
      12,
      11,
      14,
      2,
      6,
      5,
      10,
      4,
      0,
      15,
      8,
      9,
      0,
      5,
      7,
      2,
      4,
      10,
      15,
      14,
      1,
      11,
      12,
      6,
      8,
      3,
      13,
      2,
      12,
      6,
      10,
      0,
      11,
      8,
      3,
      4,
      13,
      7,
      5,
      15,
      14,
      1,
      9
    ]);
  }
});

// node_modules/@noble/hashes/esm/_u64.js
function fromBig(n2, le = false) {
  if (le)
    return { h: Number(n2 & U32_MASK64), l: Number(n2 >> _32n & U32_MASK64) };
  return { h: Number(n2 >> _32n & U32_MASK64) | 0, l: Number(n2 & U32_MASK64) | 0 };
}
function add(Ah, Al, Bh, Bl) {
  const l = (Al >>> 0) + (Bl >>> 0);
  return { h: Ah + Bh + (l / 2 ** 32 | 0) | 0, l: l | 0 };
}
var U32_MASK64, _32n, rotrSH, rotrSL, rotrBH, rotrBL, rotr32H, rotr32L, add3L, add3H;
var init_u64 = __esm({
  "node_modules/@noble/hashes/esm/_u64.js"() {
    U32_MASK64 = /* @__PURE__ */ BigInt(2 ** 32 - 1);
    _32n = /* @__PURE__ */ BigInt(32);
    rotrSH = (h, l, s) => h >>> s | l << 32 - s;
    rotrSL = (h, l, s) => h << 32 - s | l >>> s;
    rotrBH = (h, l, s) => h << 64 - s | l >>> s - 32;
    rotrBL = (h, l, s) => h >>> s - 32 | l << 64 - s;
    rotr32H = (_h, l) => l;
    rotr32L = (h, _l) => h;
    add3L = (Al, Bl, Cl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0);
    add3H = (low, Ah, Bh, Ch) => Ah + Bh + Ch + (low / 2 ** 32 | 0) | 0;
  }
});

// node_modules/@noble/hashes/esm/blake2.js
function G1b(a, b, c, d, msg, x) {
  const Xl = msg[x], Xh = msg[x + 1];
  let Al = BBUF[2 * a], Ah = BBUF[2 * a + 1];
  let Bl = BBUF[2 * b], Bh = BBUF[2 * b + 1];
  let Cl = BBUF[2 * c], Ch = BBUF[2 * c + 1];
  let Dl = BBUF[2 * d], Dh = BBUF[2 * d + 1];
  let ll = add3L(Al, Bl, Xl);
  Ah = add3H(ll, Ah, Bh, Xh);
  Al = ll | 0;
  ({ Dh, Dl } = { Dh: Dh ^ Ah, Dl: Dl ^ Al });
  ({ Dh, Dl } = { Dh: rotr32H(Dh, Dl), Dl: rotr32L(Dh, Dl) });
  ({ h: Ch, l: Cl } = add(Ch, Cl, Dh, Dl));
  ({ Bh, Bl } = { Bh: Bh ^ Ch, Bl: Bl ^ Cl });
  ({ Bh, Bl } = { Bh: rotrSH(Bh, Bl, 24), Bl: rotrSL(Bh, Bl, 24) });
  BBUF[2 * a] = Al, BBUF[2 * a + 1] = Ah;
  BBUF[2 * b] = Bl, BBUF[2 * b + 1] = Bh;
  BBUF[2 * c] = Cl, BBUF[2 * c + 1] = Ch;
  BBUF[2 * d] = Dl, BBUF[2 * d + 1] = Dh;
}
function G2b(a, b, c, d, msg, x) {
  const Xl = msg[x], Xh = msg[x + 1];
  let Al = BBUF[2 * a], Ah = BBUF[2 * a + 1];
  let Bl = BBUF[2 * b], Bh = BBUF[2 * b + 1];
  let Cl = BBUF[2 * c], Ch = BBUF[2 * c + 1];
  let Dl = BBUF[2 * d], Dh = BBUF[2 * d + 1];
  let ll = add3L(Al, Bl, Xl);
  Ah = add3H(ll, Ah, Bh, Xh);
  Al = ll | 0;
  ({ Dh, Dl } = { Dh: Dh ^ Ah, Dl: Dl ^ Al });
  ({ Dh, Dl } = { Dh: rotrSH(Dh, Dl, 16), Dl: rotrSL(Dh, Dl, 16) });
  ({ h: Ch, l: Cl } = add(Ch, Cl, Dh, Dl));
  ({ Bh, Bl } = { Bh: Bh ^ Ch, Bl: Bl ^ Cl });
  ({ Bh, Bl } = { Bh: rotrBH(Bh, Bl, 63), Bl: rotrBL(Bh, Bl, 63) });
  BBUF[2 * a] = Al, BBUF[2 * a + 1] = Ah;
  BBUF[2 * b] = Bl, BBUF[2 * b + 1] = Bh;
  BBUF[2 * c] = Cl, BBUF[2 * c + 1] = Ch;
  BBUF[2 * d] = Dl, BBUF[2 * d + 1] = Dh;
}
function checkBlake2Opts(outputLen, opts = {}, keyLen, saltLen, persLen) {
  anumber(keyLen);
  if (outputLen < 0 || outputLen > keyLen)
    throw new Error("outputLen bigger than keyLen");
  const { key: key2, salt, personalization } = opts;
  if (key2 !== void 0 && (key2.length < 1 || key2.length > keyLen))
    throw new Error("key length must be undefined or 1.." + keyLen);
  if (salt !== void 0 && salt.length !== saltLen)
    throw new Error("salt must be undefined or " + saltLen);
  if (personalization !== void 0 && personalization.length !== persLen)
    throw new Error("personalization must be undefined or " + persLen);
}
var B2B_IV, BBUF, BLAKE2, BLAKE2b, blake2b;
var init_blake2 = __esm({
  "node_modules/@noble/hashes/esm/blake2.js"() {
    init_blake();
    init_u64();
    init_utils();
    B2B_IV = /* @__PURE__ */ Uint32Array.from([
      4089235720,
      1779033703,
      2227873595,
      3144134277,
      4271175723,
      1013904242,
      1595750129,
      2773480762,
      2917565137,
      1359893119,
      725511199,
      2600822924,
      4215389547,
      528734635,
      327033209,
      1541459225
    ]);
    BBUF = /* @__PURE__ */ new Uint32Array(32);
    BLAKE2 = class extends Hash {
      constructor(blockLen, outputLen) {
        super();
        this.finished = false;
        this.destroyed = false;
        this.length = 0;
        this.pos = 0;
        anumber(blockLen);
        anumber(outputLen);
        this.blockLen = blockLen;
        this.outputLen = outputLen;
        this.buffer = new Uint8Array(blockLen);
        this.buffer32 = u32(this.buffer);
      }
      update(data) {
        aexists(this);
        data = toBytes(data);
        abytes(data);
        const { blockLen, buffer, buffer32 } = this;
        const len = data.length;
        const offset = data.byteOffset;
        const buf = data.buffer;
        for (let pos = 0; pos < len; ) {
          if (this.pos === blockLen) {
            swap32IfBE(buffer32);
            this.compress(buffer32, 0, false);
            swap32IfBE(buffer32);
            this.pos = 0;
          }
          const take = Math.min(blockLen - this.pos, len - pos);
          const dataOffset = offset + pos;
          if (take === blockLen && !(dataOffset % 4) && pos + take < len) {
            const data32 = new Uint32Array(buf, dataOffset, Math.floor((len - pos) / 4));
            swap32IfBE(data32);
            for (let pos32 = 0; pos + blockLen < len; pos32 += buffer32.length, pos += blockLen) {
              this.length += blockLen;
              this.compress(data32, pos32, false);
            }
            swap32IfBE(data32);
            continue;
          }
          buffer.set(data.subarray(pos, pos + take), this.pos);
          this.pos += take;
          this.length += take;
          pos += take;
        }
        return this;
      }
      digestInto(out) {
        aexists(this);
        aoutput(out, this);
        const { pos, buffer32 } = this;
        this.finished = true;
        clean(this.buffer.subarray(pos));
        swap32IfBE(buffer32);
        this.compress(buffer32, 0, true);
        swap32IfBE(buffer32);
        const out32 = u32(out);
        this.get().forEach((v, i) => out32[i] = swap8IfBE(v));
      }
      digest() {
        const { buffer, outputLen } = this;
        this.digestInto(buffer);
        const res = buffer.slice(0, outputLen);
        this.destroy();
        return res;
      }
      _cloneInto(to) {
        const { buffer, length, finished: finished2, destroyed, outputLen, pos } = this;
        to || (to = new this.constructor({ dkLen: outputLen }));
        to.set(...this.get());
        to.buffer.set(buffer);
        to.destroyed = destroyed;
        to.finished = finished2;
        to.length = length;
        to.pos = pos;
        to.outputLen = outputLen;
        return to;
      }
      clone() {
        return this._cloneInto();
      }
    };
    BLAKE2b = class extends BLAKE2 {
      constructor(opts = {}) {
        const olen = opts.dkLen === void 0 ? 64 : opts.dkLen;
        super(128, olen);
        this.v0l = B2B_IV[0] | 0;
        this.v0h = B2B_IV[1] | 0;
        this.v1l = B2B_IV[2] | 0;
        this.v1h = B2B_IV[3] | 0;
        this.v2l = B2B_IV[4] | 0;
        this.v2h = B2B_IV[5] | 0;
        this.v3l = B2B_IV[6] | 0;
        this.v3h = B2B_IV[7] | 0;
        this.v4l = B2B_IV[8] | 0;
        this.v4h = B2B_IV[9] | 0;
        this.v5l = B2B_IV[10] | 0;
        this.v5h = B2B_IV[11] | 0;
        this.v6l = B2B_IV[12] | 0;
        this.v6h = B2B_IV[13] | 0;
        this.v7l = B2B_IV[14] | 0;
        this.v7h = B2B_IV[15] | 0;
        checkBlake2Opts(olen, opts, 64, 16, 16);
        let { key: key2, personalization, salt } = opts;
        let keyLength = 0;
        if (key2 !== void 0) {
          key2 = toBytes(key2);
          keyLength = key2.length;
        }
        this.v0l ^= this.outputLen | keyLength << 8 | 1 << 16 | 1 << 24;
        if (salt !== void 0) {
          salt = toBytes(salt);
          const slt = u32(salt);
          this.v4l ^= swap8IfBE(slt[0]);
          this.v4h ^= swap8IfBE(slt[1]);
          this.v5l ^= swap8IfBE(slt[2]);
          this.v5h ^= swap8IfBE(slt[3]);
        }
        if (personalization !== void 0) {
          personalization = toBytes(personalization);
          const pers = u32(personalization);
          this.v6l ^= swap8IfBE(pers[0]);
          this.v6h ^= swap8IfBE(pers[1]);
          this.v7l ^= swap8IfBE(pers[2]);
          this.v7h ^= swap8IfBE(pers[3]);
        }
        if (key2 !== void 0) {
          const tmp = new Uint8Array(this.blockLen);
          tmp.set(key2);
          this.update(tmp);
        }
      }
      // prettier-ignore
      get() {
        let { v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h } = this;
        return [v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h];
      }
      // prettier-ignore
      set(v0l, v0h, v1l, v1h, v2l, v2h, v3l, v3h, v4l, v4h, v5l, v5h, v6l, v6h, v7l, v7h) {
        this.v0l = v0l | 0;
        this.v0h = v0h | 0;
        this.v1l = v1l | 0;
        this.v1h = v1h | 0;
        this.v2l = v2l | 0;
        this.v2h = v2h | 0;
        this.v3l = v3l | 0;
        this.v3h = v3h | 0;
        this.v4l = v4l | 0;
        this.v4h = v4h | 0;
        this.v5l = v5l | 0;
        this.v5h = v5h | 0;
        this.v6l = v6l | 0;
        this.v6h = v6h | 0;
        this.v7l = v7l | 0;
        this.v7h = v7h | 0;
      }
      compress(msg, offset, isLast) {
        this.get().forEach((v, i) => BBUF[i] = v);
        BBUF.set(B2B_IV, 16);
        let { h, l } = fromBig(BigInt(this.length));
        BBUF[24] = B2B_IV[8] ^ l;
        BBUF[25] = B2B_IV[9] ^ h;
        if (isLast) {
          BBUF[28] = ~BBUF[28];
          BBUF[29] = ~BBUF[29];
        }
        let j = 0;
        const s = BSIGMA;
        for (let i = 0; i < 12; i++) {
          G1b(0, 4, 8, 12, msg, offset + 2 * s[j++]);
          G2b(0, 4, 8, 12, msg, offset + 2 * s[j++]);
          G1b(1, 5, 9, 13, msg, offset + 2 * s[j++]);
          G2b(1, 5, 9, 13, msg, offset + 2 * s[j++]);
          G1b(2, 6, 10, 14, msg, offset + 2 * s[j++]);
          G2b(2, 6, 10, 14, msg, offset + 2 * s[j++]);
          G1b(3, 7, 11, 15, msg, offset + 2 * s[j++]);
          G2b(3, 7, 11, 15, msg, offset + 2 * s[j++]);
          G1b(0, 5, 10, 15, msg, offset + 2 * s[j++]);
          G2b(0, 5, 10, 15, msg, offset + 2 * s[j++]);
          G1b(1, 6, 11, 12, msg, offset + 2 * s[j++]);
          G2b(1, 6, 11, 12, msg, offset + 2 * s[j++]);
          G1b(2, 7, 8, 13, msg, offset + 2 * s[j++]);
          G2b(2, 7, 8, 13, msg, offset + 2 * s[j++]);
          G1b(3, 4, 9, 14, msg, offset + 2 * s[j++]);
          G2b(3, 4, 9, 14, msg, offset + 2 * s[j++]);
        }
        this.v0l ^= BBUF[0] ^ BBUF[16];
        this.v0h ^= BBUF[1] ^ BBUF[17];
        this.v1l ^= BBUF[2] ^ BBUF[18];
        this.v1h ^= BBUF[3] ^ BBUF[19];
        this.v2l ^= BBUF[4] ^ BBUF[20];
        this.v2h ^= BBUF[5] ^ BBUF[21];
        this.v3l ^= BBUF[6] ^ BBUF[22];
        this.v3h ^= BBUF[7] ^ BBUF[23];
        this.v4l ^= BBUF[8] ^ BBUF[24];
        this.v4h ^= BBUF[9] ^ BBUF[25];
        this.v5l ^= BBUF[10] ^ BBUF[26];
        this.v5h ^= BBUF[11] ^ BBUF[27];
        this.v6l ^= BBUF[12] ^ BBUF[28];
        this.v6h ^= BBUF[13] ^ BBUF[29];
        this.v7l ^= BBUF[14] ^ BBUF[30];
        this.v7h ^= BBUF[15] ^ BBUF[31];
        clean(BBUF);
      }
      destroy() {
        this.destroyed = true;
        clean(this.buffer32);
        this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
      }
    };
    blake2b = /* @__PURE__ */ createOptHasher((opts) => new BLAKE2b(opts));
  }
});

// core/src/view/ss58.ts
function ss58(hex2) {
  const key2 = Uint8Array.from(hex2.slice(2).match(/../g) ?? [], (b) => Number.parseInt(b, 16));
  const body = Uint8Array.from([PREFIX, ...key2]);
  const check = blake2b(Uint8Array.from([...WORD, ...body]), { dkLen: 64 }).slice(0, 2);
  let x = [...body, ...check].reduce((sum2, b) => sum2 * 256n + BigInt(b), 0n);
  let out = "";
  for (; x > 0n; x /= 58n) out = ALPHABET[Number(x % 58n)] + out;
  return out;
}
var ALPHABET, PREFIX, WORD;
var init_ss58 = __esm({
  "core/src/view/ss58.ts"() {
    "use strict";
    init_blake2();
    ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    PREFIX = 42;
    WORD = new TextEncoder().encode("SS58PRE");
  }
});

// core/src/view/text.ts
var escapeText;
var init_text = __esm({
  "core/src/view/text.ts"() {
    "use strict";
    escapeText = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  }
});

// core/src/view/report.ts
function opened(s) {
  const rows = (values, prefix = "") => Object.entries(values).map(
    ([k, v]) => `<tr${v.before !== v.after ? ' class="differs"' : ""}><th>${prefix}${STORED[k] ?? escapeText(k)}</th><td>${value(v.before)}</td><td>${value(v.after)}</td></tr>`
  ).join("");
  const sources = [
    ["miner", "for its work as a miner"],
    ["own", "on its own stake"],
    ["root", "on root stake"],
    ["take", "its take from others"]
  ].filter(([k]) => s.parts[k].before || s.parts[k].after).map(
    ([k, label]) => `<tr${s.parts[k].before !== s.parts[k].after ? ' class="differs"' : ""}><th>${label}</th><td>${amount(s.parts[k].before)}</td><td>${amount(s.parts[k].after)}</td></tr>`
  ).join("");
  const same = [s.values, ...s.mech.map((m) => m.values)].every(
    (v) => Object.values(v).every((x) => x.before === x.after)
  );
  const why = same && s.moved ? '<p class="why">The stored scores are the same on both sides: the pay differs because the amount shared out does.</p>' : "";
  const mechs = s.mech.map(
    (m) => `<tr><th>miner pay, mechanism ${Number(m.id)}</th><td>${amount(m.before)}</td><td>${amount(m.after)}</td></tr>${rows(m.values, s.mech.length > 1 ? `m${Number(m.id)} ` : "")}`
  ).join("");
  return `<div class="opened"><p class="hotkey">hotkey <code>${escapeText(ss58(s.hotkey))}</code></p>${why}<table><thead><tr><th>pay, by source (alpha)</th><th>unchanged</th><th>changed</th></tr></thead><tbody>${sources}</tbody></table><table><thead><tr><th>stored on chain</th><th>unchanged</th><th>changed</th></tr></thead><tbody>${rows(s.values)}${mechs}</tbody></table></div>`;
}
function slotRow(s, max, sharesOnly) {
  const d = s.after - s.before;
  const width = Math.max(3, Math.round(Math.abs(d) / (max || 1) * 100));
  const way = d < 0 ? "loses" : "gains";
  return `<details class="slot ${way}" data-uid="${Number(s.uid)}" data-hotkey="${escapeText(ss58(s.hotkey))}"><summary><span class="num">${Number(s.uid)}</span><span class="role" title="${escapeText(s.role.join(", "))}">${escapeText(shortRole(s.role))}</span><span class="amt">${paid(s.before)}</span><span class="bar" aria-hidden="true"><i style="width:${width}%"></i></span><span class="amt">${paid(s.after)}</span><span class="pct">${pct(s, sharesOnly)}</span></summary>${opened(s)}</details>`;
}
function list2(title, cls, slots, max, limit, sharesOnly) {
  const first = slots.slice(0, limit);
  const more = slots.slice(limit);
  const body = slots.length ? `${HEAD}${first.map((s) => slotRow(s, max, sharesOnly)).join("")}${more.length ? `<details class="more"><summary>${plural2(more.length, "more slot")}</summary>${more.map((s) => slotRow(s, max, sharesOnly)).join("")}</details>` : ""}` : '<p class="none">Nobody.</p>';
  const hint = slots.length ? '<p class="why">Open a row to see what the chain stored.</p>' : "";
  return `<section class="bank ${cls}" aria-label="${title}"><h2>${title} <small>${slots.length}</small></h2>${hint}${body}</section>`;
}
function pots(r) {
  const t = r.totals;
  const line = (w) => `<strong>${Math.abs(w.after - w.before) < MOVED_ALPHA ? paid(w.before) : `${paid(w.before)} \u2192 ${paid(w.after)}`}</strong>`;
  if ([t.miners, t.validators, t.owner].every((w) => Math.abs(w.after - w.before) < MOVED_ALPHA)) return "";
  const root = { before: r.pot.control.root, after: r.pot.changed.root };
  const never = neverPaid(r);
  const cells = [
    `miners ${line(t.miners)}`,
    ...t.withheld.before || t.withheld.after ? [`nobody ${line(t.withheld)}`] : [],
    `validators ${line(t.validators)}`,
    `owner ${line(t.owner)}`,
    ...never >= MOVED_ALPHA ? [
      `never paid <strong>${paid(never)}</strong>, ${Number((t.neverPaidPercent ?? 0).toFixed(1))}% of the output`
    ] : []
  ];
  const parents = t.outside.before >= MOVED_ALPHA || t.outside.after >= MOVED_ALPHA ? `Of the validators\u2019 part, ${line(t.outside)} goes to parent hotkeys without a slot here, so the lists here cannot show it. ${line(root)} is for root stake.` : `Of the validators\u2019 part, ${line(root)} is for root stake.`;
  return `<p class="pots">Alpha in this epoch: ${cells.map((c) => `<span>${c}</span>`).join("")}</p><p class="tail">${parents}${rootFirst(r)}</p>`;
}
function neverPaid(r) {
  const t = r.totals;
  const part = (t.neverPaidPercent ?? 0) / 100;
  const given = t.miners.before + t.withheld.before + t.validators.before + t.owner.before;
  return part > 0 && part < 1 ? given * part / (1 - part) : 0;
}
function rootFirst(r) {
  const [was, now] = [r.pot.control, r.pot.changed];
  const times = now.validator / was.validator;
  if (r.change.kind !== "split" || !(times >= 5 || times <= 0.2)) return "";
  if (Math.abs(was.root - now.root) >= MOVED_ALPHA) return "";
  return ` Root is paid first, the same on both sides. What is left for stake on the subnet itself goes from <strong>${paid(was.validator)} to ${paid(now.validator)}</strong>, and that is why a validator paid for its own stake moves so far.`;
}
function banks(r, { limit = 8 } = {}) {
  const up2 = winners(r);
  const down = losers(r);
  const max = Math.max(0, ...[...up2, ...down].map((s) => Math.abs(s.after - s.before)));
  const sharesOnly = potNotFull(r);
  const less = slightly(r, "down").length;
  const more = slightly(r, "up").length;
  const tail = less || more ? `<p class="tail">Not listed, because it is less than ${MOVED_PERCENT}%: ${plural2(less, "slot")} lose and ${n(more)} gain.</p>` : "";
  const times = [...up2, ...down].some((s) => pct(s, sharesOnly).includes("\xD7")) ? '<p class="tail">\xD712 means 12 times as much as before.</p>' : "";
  return `${pots(r)}${list2("Gain", "gain", up2, max, limit, sharesOnly)}${list2("Lose", "loss", down, max, limit, sharesOnly)}${tail}${times}`;
}
function trust(r) {
  const control2 = controlText(r.control);
  const bad2 = r.control.misses.length > 0;
  const t = r.totals;
  const held = t.withheld.before || t.withheld.after ? `held back from the owner's own slots ${amount(t.withheld.before)} \u2192 ${amount(t.withheld.after)}, ` : "";
  const pot = `${r.pot.dividedAgain ? "mainnet's own, divided again by the new split" : "mainnet's own"}: ${n(r.pot.blocks)} of ${n(r.pot.of)} blocks${r.pot.dividedAgain ? ". That one step is dryfork's own rule; the epoch after it is run by the chain's code" : ""}`;
  const edits = r.edits.length ? `<ul>${r.edits.map((e) => `<li>${escapeText(e.label)} <code>${escapeText(e.name)}</code> <small>(${escapeText(e.branch)})</small></li>`).join("")}</ul>` : "<p>none besides the change</p>";
  const send = r.send ? r.send.text : r.change.sender === "root" ? "An owner cannot send this: only root can." : "";
  return `<section class="trust" aria-label="Can you trust it?">
<h2>Can you trust it?</h2>
<h3>Unchanged fork against mainnet</h3><p class="check${bad2 ? " bad" : ""}">${prose(control2)}</p>
<h3>The same epoch with your change</h3><p>Run on the same fork, by the same released runtime. Mainnet never ran it, so there is nothing to compare this side with. ${prose(r.change.realCase.text)}</p>
<h3>Pay shared out</h3><p>${prose(pot)}</p>
${send ? `<h3>Sending it</h3><p>${prose(send)}</p>` : ""}
<details class="more"><summary>Edits, what is not listed, and the runtime\u2019s hash</summary>
<h3>Edits we made to the state</h3>${edits}
<h3>Not on the lists</h3><p>${held}parent hotkeys without a slot here ${amount(t.outside.before)} \u2192 ${amount(t.outside.after)}, owner\u2019s cut ${amount(t.owner.before)} \u2192 ${amount(t.owner.after)} alpha.</p>
<h3>Runtime</h3><p>Bittensor's own, spec ${Number(r.runtime.spec)}<br><code class="hash">sha256 ${escapeText(r.runtime.sha256)}</code></p>
</details>
</section>`;
}
function who(list3) {
  const validators = list3.filter((s) => s.role.includes("validator")).length;
  const miners = list3.filter((s) => !s.role.includes("validator") && s.role.includes("miner")).length;
  if (miners + validators < list3.length) return plural2(list3.length, "slot");
  return [miners && plural2(miners, "miner"), validators && plural2(validators, "validator")].filter(Boolean).join(" and ");
}
function heldBack(r, alpha2) {
  const own = r.slots.filter((s) => (s.withheld?.after ?? 0) - (s.withheld?.before ?? 0) >= MOVED_ALPHA);
  if (!own.length || !own.every((s) => s.role.includes("owner"))) return `${alpha2}.`;
  const scored = r.slots[0].mech.map(
    (_, i) => r.slots.filter((s) => Number(s.mech[i]?.values.incentive?.after ?? 0) > 0)
  );
  const [at2, more] = scored.flatMap((slots, i) => slots.includes(own[0]) ? [i] : []);
  if (own.length === 1 && scored.length === 2 && more === void 0 && scored[at2]?.length === 1)
    return `${alpha2} goes to the ${at2 ? "second" : "first"} competition, where the only miner with a score is the owner\u2019s own slot ${Number(own[0].uid)}: the chain burns or recycles it.`;
  const where = own.length === 1 ? `slot ${Number(own[0].uid)}` : "slots";
  return `${alpha2} falls to the owner\u2019s own ${where}, and the chain burns or recycles it.`;
}
function onlyEarner(r, gains) {
  const entry = splitBefore(r);
  const [was, now] = [sharesOf(entry?.before), sharesOf(entry?.after)];
  const at2 = was.indexOf(0);
  if (gains.length !== 1 || was.length !== 2 || now.length !== 2 || at2 < 0 || !now[at2]) return "";
  const whole3 = now[0] + now[1];
  const fromNew = (s) => {
    const d = s.values.dividends;
    return (Number(d?.after ?? 0) - Number(d?.before ?? 0) * now[1 - at2] / whole3) * whole3 / now[at2];
  };
  const earns = r.slots.filter((s) => fromNew(s) > 65535 / 1e3);
  if (earns.length !== 1 || earns[0] !== gains[0] || fromNew(gains[0]) < 65535 * 0.99) return "";
  return ` Validator ${Number(gains[0].uid)} gains because it alone earns dividends there.`;
}
function outcome(r) {
  if (r.control.misses.length) return escapeText(r.next);
  const none2 = noMove(r);
  if (none2) return escapeText(none2);
  const down = losers(r);
  const up2 = winners(r);
  const worst = [...down].sort((a, b) => a.before - a.after - (b.before - b.after)).at(-1);
  const best = [...up2].sort((a, b) => a.after - a.before - (b.after - b.before)).at(-1);
  const same = down.length > 1 && down.every((s) => Math.abs((s.pct ?? 0) - (down[0].pct ?? 0)) < 0.05);
  const miners = same && down.every((s) => s.role.includes("miner") && s.role.length === 1);
  if (miners)
    return `<span class="loses">All ${down.length} paid miners lose ${size(down[0].pct ?? 0)}.</span>${up2.length ? ` <span class="gains">${plural2(up2.length, "validator")} gain${up2.length === 1 ? "s" : ""}.</span>` : ""}${best ? ` <span class="alpha">Most alpha gained: slot ${Number(best.uid)}${best.role.includes("owner") ? ", the owner's own" : ""}, ${amount(best.before)} \u2192 ${amount(best.after)} alpha.</span>` : ""}`;
  const nobody = r.totals.withheld.after - r.totals.withheld.before;
  const forMiners = r.totals.miners.before + r.totals.withheld.before;
  const lost = nobody >= forMiners / 100 && nobody >= MOVED_ALPHA;
  const part = Math.round(nobody / forMiners * 100);
  const much = r.totals.withheld.before >= MOVED_ALPHA ? `${part}% more of` : part === 50 ? "Half" : `${part}% of`;
  const only = up2.length === 1 && up2[0].before >= 1 ? ` ${size(up2[0].pct ?? 0)}` : "";
  if (worst) {
    const loses = `<span class="loses">${who(down)} lose${down.length === 1 ? "s" : ""}${lost ? "" : " pay"}</span>`;
    const gains = up2.length ? `, <span class="gains">${who(up2)} gain${up2.length === 1 ? "s" : ""}${only}</span>` : "";
    if (lost)
      return `<span class="nobody">${much} the miners\u2019 pay goes to nobody.</span> <span class="who">${loses}${gains}.</span> <span class="alpha">${heldBack(r, `${amount(nobody)} of ${amount(forMiners)} alpha`)}${onlyEarner(r, up2)}</span>`;
    return `${loses}${gains}. <span class="alpha">Most alpha lost: slot ${Number(worst.uid)}, ${amount(worst.before)} \u2192 ${amount(worst.after)} (\u2212${size(worst.pct ?? 0)}).</span>`;
  }
  return `<span class="gains">${who(up2)} gain${up2.length === 1 ? "s" : ""} pay, nobody loses.</span>${best ? ` <span class="alpha">Most alpha gained: slot ${Number(best.uid)}, ${signed(best.after - best.before)} alpha.</span>` : ""}`;
}
function plainChange(r) {
  const c = r.change;
  const value2 = c.text.replace(/^--\S+\s+/, "");
  if (c.kind === "runtime")
    return r.upgradedTo?.source === "file" ? `A runtime build of your own (version ${r.upgradedTo.spec}), not a release, replaces v${r.runtime.spec}.` : `Bittensor's runtime moves from v${r.runtime.spec} to v${r.upgradedTo?.spec}.`;
  if (c.kind === "split" && r.pot.split) {
    const names = {
      miner: "miners",
      validator: "validators",
      owner: "the owner",
      burn: "burned",
      recycle: "recycled"
    };
    const parts = Object.entries(r.pot.split).filter(([, w]) => w.before > 0.05 || w.after > 0.05).sort((a, b) => b[1].before - a[1].before).map(([p, w]) => {
      const [x, y] = [Number(w.before.toFixed(1)), Number(w.after.toFixed(1))];
      return x === y ? `${names[p] ?? p} stay${p === "miner" || p === "validator" ? "" : "s"} at ${y}%` : `${names[p] ?? p} ${x}% \u2192 ${y}%`;
    });
    return `The subnet's output is divided differently: ${parts.join(", ")}.`;
  }
  if (c.kind === "silence") return `The validator in slot ${value2} stops setting weights.`;
  if (c.kind === "stake") {
    const [slot, tao] = value2.split("=");
    return `The stake of slot ${slot} changes by ${tao} TAO.`;
  }
  if (c.kind === "weights") return "Validators set the weights you gave.";
  const [name2, to] = value2.split("=");
  if (name2 === "epoch_consensus")
    return to === "null" ? "The consensus mode becomes Null instead of Yuma." : "The consensus mode becomes Yuma instead of Null.";
  if (name2 === "mechanism_split") {
    const shares = (hex2) => {
      const parts = sharesOf(hex2);
      const all = parts.reduce((x, y) => x + y, 0);
      return all ? parts.map((x) => Math.round(x / all * 100)).join("/") : "";
    };
    const wrote = splitBefore(r);
    const [was, now] = [shares(wrote?.before), shares(wrote?.after)];
    if (now)
      return `If the subnet\u2019s competitions, its mechanisms, shared the output ${now} instead of ${was || "equally"}:`;
  }
  const said = name2 === "yuma3_enabled" ? `Yuma3 is turned ${to}.` : `The setting ${name2} becomes ${to}.`;
  return THROUGH_BONDS.has(name2) ? `${said} ${ONE_STEP}` : said;
}
var n, plural2, pct, paid, signed, command, STORED, value, shortRole, HEAD, noMove, prose, size, sharesOf, splitBefore, nextLine, repeat, collar;
var init_report2 = __esm({
  "core/src/view/report.ts"() {
    "use strict";
    init_report();
    init_report_types();
    init_ss58();
    init_text();
    n = (x) => Number(x).toLocaleString("en-US");
    plural2 = (k, word) => `${n(k)} ${word}${k === 1 ? "" : "s"}`;
    pct = (s, sharesOnly) => percentText(s, sharesOnly).replace("-", "\u2212").replace(/^x/, "\xD7").replace(" alpha", "<small>alpha</small>");
    paid = (x) => x === 0 ? "0" : amount(x);
    signed = (x) => `${x > 0 ? "+" : x < 0 ? "\u2212" : ""}${amount(Math.abs(x))}`;
    command = (r) => {
      const run2 = "npx github:edycutjong/dryfork";
      if (r.kind !== "upgrade") {
        const change2 = r.change.kind === "weights" ? "--weights weights.json" : r.change.text;
        return `${run2} what-if --netuid ${r.netuid} --block ${r.epochBlock} ${change2}`;
      }
      return r.upgradedTo?.source === "file" ? `${run2} upgrade --netuid ${r.netuid} --wasm your-build.wasm${r.upgradedTo.migrations === "skipped" ? " --no-migrations" : ""}` : `${run2} upgrade --netuid ${r.netuid} --from v${r.runtime.spec} --to v${r.upgradedTo?.spec}`;
    };
    STORED = {
      incentive: "incentive",
      consensus: "consensus",
      consensusByMechanism: "consensus by mechanism",
      dividends: "dividends",
      validatorTrust: "validator trust",
      stakeWeight: "stake weight",
      validatorPermit: "validator permit",
      active: "active"
    };
    value = (v) => v === null ? "\u2013" : typeof v === "boolean" ? v ? "yes" : "no" : n(v);
    shortRole = (role) => role.length > 1 ? role.map((x) => x === "validator" ? "val." : x).join(", ") : role[0] ?? "";
    HEAD = '<div class="slot-head" aria-hidden="true"><span>UID</span><span>role</span><span class="amt">before</span><span></span><span class="amt">after</span><span class="pct">change</span></div>';
    noMove = (r) => winners(r).length || losers(r).length ? "" : r.change.inForce ? "This is already in force on this subnet, so sending it changes nothing." : `This change moves no slot by ${MOVED_PERCENT}% or more in this epoch.`;
    prose = (s) => escapeText(
      s.replace(/(?<=\bblock )\d{4,}\b|\b\d{4,}(?= blocks\b)/g, (x) => n(Number(x))).replace(/(?<=[a-z])'(?=[a-z\s])/g, "\u2019")
    );
    size = (p) => `${Math.abs(p) >= 100 ? Math.round(Math.abs(p)) : Math.abs(p).toFixed(1)}%`;
    sharesOf = (hex2) => hex2?.slice(4).match(/.{4}/g)?.map((x) => Number.parseInt(x.slice(2) + x.slice(0, 2), 16)) ?? [];
    splitBefore = (r) => r.change.wrote.find((e) => e.name.endsWith(".MechanismEmissionSplit"));
    nextLine = (r) => `<p class="next"><strong>Next:</strong> ${escapeText(r.next)}</p>`;
    repeat = (r) => `<p class="repeat">Repeat it yourself: <code>${escapeText(command(r))}</code></p>`;
    collar = (r) => `<header class="collar"><span class="brand">Dryfork</span><span><strong>Subnet ${Number(r.netuid)}</strong>${r.subnetName ? ` <span class="name">${escapeText(r.subnetName)}</span>` : ""}</span><span>epoch <strong>${n(r.epochBlock)}</strong></span><span>runtime <strong>v${Number(r.runtime.spec)}</strong></span></header>`;
  }
});

// core/src/view/river.ts
function threads(r) {
  const floor = Math.min(movedFloor(r), 1e-3);
  const paid2 = r.slots.filter((s) => Math.max(s.before, s.after) > DUST).map((s) => ({ uid: s.uid, before: s.before, after: s.after, slot: s })).sort((a, b) => b.before - a.before || b.after - a.after);
  const shown2 = paid2.filter((t) => Math.max(t.before, t.after) >= floor).slice(0, MOST_THREADS);
  const rest = paid2.filter((t) => !shown2.includes(t));
  if (rest.length)
    shown2.push({
      uid: "rest",
      before: rest.reduce((n2, t) => n2 + t.before, 0),
      after: rest.reduce((n2, t) => n2 + t.after, 0)
    });
  const { before, after } = r.totals.withheld;
  if (before > DUST || after > DUST) shown2.push({ uid: "withheld", before, after });
  return shown2;
}
function worn(points, reach) {
  const raw = Array.from({ length: 401 }, (_, i) => at(points, i / 400));
  const far = [0];
  for (let i = 1; i < raw.length; i++)
    far.push(far[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  const n2 = Math.max(24, Math.round(far.at(-1) / 6));
  let k = 0;
  let line = Array.from({ length: n2 + 1 }, (_, i) => {
    const d = far.at(-1) * i / n2;
    while (k < raw.length - 2 && far[k + 1] < d) k++;
    const u = (d - far[k]) / (far[k + 1] - far[k] || 1);
    return [raw[k][0] + (raw[k + 1][0] - raw[k][0]) * u, raw[k][1] + (raw[k + 1][1] - raw[k][1]) * u];
  });
  for (let pass = 2 * (reach / 6) ** 2; pass > 0; pass--)
    line = line.map((p, i) => {
      if (i === 0 || i === n2) return p;
      const [a, b] = [line[i - 1], line[i + 1]];
      return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4];
    });
  return line;
}
function courses(shape) {
  const reach = shape.water * 0.36;
  const river2 = worn([...shape.trunk, ...shape.main.slice(1)], reach);
  const [x, y] = shape.trunk.at(-1);
  const away = river2.map((p) => Math.hypot(p[0] - x, p[1] - y));
  const fork = away.indexOf(Math.min(...away));
  return { river: river2, fork, dry: worn([river2[fork], ...shape.dry.slice(1)], reach) };
}
function contours(shape, seed) {
  const { river: river2, dry } = courses(shape);
  const pts = [...river2, ...dry].filter((_, i) => i % 3 === 0);
  const height = (x, y) => {
    let s = 0;
    for (const p of pts) s += Math.exp(-Math.hypot(p[0] - x, p[1] - y) / 26);
    const d = -26 * Math.log(s + 1e-12);
    return d * 0.9 + 36 * Math.sin(x / 104 + 1.2 * Math.sin(y / 91) + seed) + 29 * Math.sin(y / 67 + x / 180) + 13 * Math.sin((x - y) / 57);
  };
  const g = shape.grid ?? (shape.w > 600 ? 10 : 8);
  const off = shape.bleed ?? 0;
  const nx = Math.ceil((shape.w + 2 * off) / g) + 2;
  const ny = Math.ceil((shape.h + 2 * off) / g) + 2;
  const field = Array.from(
    { length: ny },
    (_, j) => Array.from({ length: nx }, (_2, i) => height(i * g - off, j * g - off))
  );
  let out = "";
  for (let level = -20, k = 0; level < 520; level += 22, k++) {
    const point = /* @__PURE__ */ new Map();
    const next = /* @__PURE__ */ new Map();
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const met = [];
        for (const [di, dj, right] of [
          [0, 0, true],
          [1, 0, false],
          [0, 1, true],
          [0, 0, false]
        ]) {
          const [x, y] = [i + di, j + dj];
          const a = field[y][x];
          const b = right ? field[y][x + 1] : field[y + 1][x];
          if (a < level === b < level) continue;
          const u = (level - a) / (b - a);
          const key2 = `${x},${y},${right}`;
          point.set(key2, [(x + (right ? u : 0)) * g - off, (y + (right ? 0 : u)) * g - off]);
          met.push(key2);
        }
        for (let e = 0; e + 1 < met.length; e += 2)
          for (const [a, b] of [
            [met[e], met[e + 1]],
            [met[e + 1], met[e]]
          ])
            next.set(a, [...next.get(a) ?? [], b]);
      }
    let d = "";
    const seen = /* @__PURE__ */ new Set();
    for (const start of [...next.keys()].sort((a, b) => next.get(a).length - next.get(b).length)) {
      if (seen.has(start)) continue;
      const line = [];
      for (let key2 = start; key2; key2 = next.get(key2).find((x) => !seen.has(x))) {
        seen.add(key2);
        line.push(point.get(key2));
      }
      if (line.length < 3) continue;
      if (next.get(start).length === 2) line.push(line[0]);
      d += `M${f1(line[0][0])} ${f1(line[0][1])}`;
      for (let i = 1; i < line.length - 1; i++) {
        const [p, q] = [line[i], line[i + 1]];
        const to = i === line.length - 2 ? q : [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        d += `Q${f1(p[0])} ${f1(p[1])} ${f1(to[0])} ${f1(to[1])}`;
      }
    }
    if (d) out += `<path d="${d}" stroke-width="${k % 5 === 4 ? 1.5 : 0.7}"/>`;
  }
  return `<g class="contours" aria-hidden="true">${out}</g>`;
}
function course(s, list3, widths, shape, fan, spring) {
  const sum2 = widths.reduce((a, b) => a + b, 0);
  const last = list3.length - 1;
  const gap = Math.min(13, shape.spread / Math.max(1, list3.length));
  let c = -sum2 / 2;
  return list3.map((t, i) => {
    const w = widths[i];
    const mid = c + w / 2;
    c += w;
    let d = "";
    let end = [0, 0];
    for (const q of s) {
      if (spring !== void 0 && q.t < spring) continue;
      const spread = fan ? Math.max(0, (q.t - 0.3) / 0.7) ** 1.35 : 0;
      const u = spring === void 0 ? 1 : Math.max(0, Math.min(1, (q.t - spring) / 0.17));
      const off = mid * (0.12 + 0.88 * u * u * (3 - 2 * u)) + (i - last / 2) * gap * spread + Math.sin(q.t * 11 + i * 1.9) * 3 * spread;
      end = [q.p[0] + q.n[0] * off, q.p[1] + q.n[1] * off];
      d += `${d ? "L" : "M"}${f1(end[0])} ${f1(end[1])}`;
    }
    return { t, d, width: Math.max(1.4, w - 0.9), end };
  });
}
function labels(drawn, shape, side, floor, ceil, sharesOnly, equals = false, slots = []) {
  const live = drawn.filter((d) => d.t.uid !== "rest" && (side === "main" ? d.t.before : d.t.after) > DUST);
  const held = live.filter((d) => d.t.uid === "withheld");
  const weight = (t) => side === "main" ? t.before : Math.abs(t.after - t.before);
  const chosen = [
    ...live.filter((d) => d.t.uid !== "withheld").sort((a, b) => weight(b.t) - weight(a.t)).slice(
      0,
      Math.max(0, (side === "dry" ? shape.forkLabels ?? shape.labels : shape.labels) - held.length)
    ),
    ...held
  ].sort((a, b) => a.end[1] - b.end[1]);
  const unnamed = slots.filter((s) => s.moved && !chosen.some((d) => d.t.uid === s.uid));
  const lose = unnamed.filter((s) => s.after < s.before).length;
  const last = chosen.findLastIndex((d) => d.t.uid !== "withheld");
  if (unnamed.length && last >= 0)
    chosen.splice(last + 1, 0, {
      t: { uid: "more", before: 0, after: 0 },
      d: "",
      width: 0,
      end: chosen[last].end
    });
  const more = `${unnamed.length} more ${lose === unnamed.length ? lose === 1 ? "loses" : "lose" : lose ? "change" : unnamed.length === 1 ? "gains" : "gain"}`;
  const room = side === "dry" ? shape.forkRoom : void 0;
  const step = room?.step ?? (side === "dry" ? 25 : 20);
  const ys = chosen.map((d) => d.end[1]);
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + step);
  const over = (ys.at(-1) ?? 0) - ceil;
  if (over > 0)
    for (let i = ys.length - 1; i >= 0; i--) ys[i] = Math.min(ys[i], ceil - (ys.length - 1 - i) * step);
  for (let i = 0; i < ys.length; i++) ys[i] = Math.max(ys[i], floor + i * step);
  const x = shape.w - (room?.right ?? (side === "dry" ? 172 : 156));
  return chosen.map((d, i) => {
    const y = ys[i];
    const t = d.t;
    if (t.uid === "more")
      return `<text class="${lose === unnamed.length ? "loses" : lose ? "on-dry" : "gains"}" x="${x}" y="${f1(y + 5)}">${more}</text>`;
    const moved = side === "dry" && t.slot?.moved;
    const held2 = side === "dry" && t.uid === "withheld" ? " held" : "";
    const cls = side === "main" ? "on-main" : !moved ? `on-dry${held2}` : t.after < t.before ? "loses" : "gains";
    const text2 = side === "dry" && t.uid !== "withheld" && (moved || t.after !== t.before) ? `${name(t)} ${whole2(change(t, sharesOnly)).replace("-", "\u2212").replace(" alpha", "")}` : held2 ? `${t.after.toFixed(2)} to nobody` : name(t);
    const half = Math.max(0, x - 6 - d.end[0]) / 2;
    return `<path class="leader" d="M${f1(d.end[0])} ${f1(d.end[1])} C${f1(d.end[0] + half)} ${f1(d.end[1])} ${f1(x - 6 - half)} ${f1(y)} ${x - 6} ${f1(y)}"/>${equals ? equalSign(x - 13, y, turn(drawn.indexOf(d), drawn.length)) : ""}<text class="${cls}" x="${x}" y="${f1(y + (held2 ? 8 : 5))}" data-uid="${escapeText(t.uid)}">${escapeText(text2)}</text>`;
  }).join("");
}
function river(r, { shape = WIDE, unproven = false, checking = false } = {}) {
  const list3 = threads(r);
  const total = list3.reduce((n2, t) => n2 + t.before, 0) || list3.reduce((n2, t) => n2 + t.after, 0) || 1;
  const k = shape.water / total;
  const widthsOf = (side) => list3.map((t) => Math.min(shape.water * 1.4, t[side] * k));
  const line = courses(shape);
  const mainland = steps(line.river, line.fork, line.river.length - 1, 72);
  const main3 = course(mainland, list3, widthsOf("before"), shape, true);
  const trunk = course(steps(line.river, 0, line.fork, 72), list3, widthsOf("before"), shape, false).map(
    (d, i) => ({
      ...d,
      d: `${d.d}L${main3[i].d.slice(1).split("L").slice(0, 3).join("L")}`
    })
  );
  const [sx, sy] = shape.trunk.at(-1);
  const leaving = steps(line.dry, 0, line.dry.length - 1, 72);
  const { p: mark, t: spring } = leaving.find(
    ({ p }) => line.river.every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) >= shape.water / 2)
  );
  const dry = course(leaving, list3, widthsOf("after"), shape, true, spring);
  const onto = course(mainland, list3, widthsOf("after"), shape, true);
  const missed = r.control.misses.length > 0;
  const sharesOnly = potNotFull(r);
  const bed = (drawn, side) => drawn.filter((d) => d.t[side] > DUST).map((d) => `<path class="bed" d="${d.d}" stroke-width="${f1(d.width + 7)}"/>`).join("");
  const water = (drawn, side, dashed, blink) => drawn.map((d, i) => {
    if (d.t[side] <= DUST) return "";
    const attrs = `data-uid="${escapeText(d.t.uid)}"${blink ? ` data-on-main="${blink[i].d}" data-own="${d.d}"` : ""}`;
    const thick = dashed && d.width > 5;
    const at2 = checking ? `;--at:${turn(i, drawn.length).toFixed(3)}` : "";
    const tint = thick ? `<path class="tint"${at2 && ` style="${at2.slice(1)}"`} d="${d.d}" stroke-width="${f1(d.width)}" ${attrs}/>` : "";
    const pct2 = change(d.t, sharesOnly);
    return `${tint}<path class="thread${dashed ? " dashed" : ""}" d="${d.d}" stroke-width="${f1(thick ? d.width * 0.62 : d.width)}"${dashed ? ` stroke-dasharray="${DASH}" stroke-dashoffset="${i * 31 % 86}"` : ""} style="--i:${i}${at2}" ${attrs}>${tip(d.t, pct2)}</path>`;
  }).join("");
  const names = shape.names ? `<text class="water-name on-main" x="${shape.names.main[0]}" y="${shape.names.main[1]}" font-size="${shape.names.size}">Mainnet</text>${checking ? `<text class="water-name on-fork same-name" x="${shape.names.same[0]}" y="${shape.names.same[1]}" font-size="${shape.names.size}">the fork, unchanged</text><text class="water-name equal-name" x="${shape.names.same[0]}" y="${shape.names.same[1]}" font-size="${shape.names.size}"><tspan class="on-fork">the fork</tspan><tspan class="is"> = </tspan><tspan class="on-main">Mainnet</tspan></text>` : `<text class="water-name on-fork" x="${shape.names.dry[0]}" y="${shape.names.dry[1]}" font-size="${shape.names.size}">the dry fork</text>`}` : "";
  const miss = missed ? `<g class="miss"><circle cx="${f1(sx + 130)}" cy="${f1(sy + 20)}" r="11"/><text x="${f1(sx + 148)}" y="${f1(sy + 26)}">does not equal mainnet</text></g>` : "";
  const paid2 = list3.filter((t) => typeof t.uid === "number").length;
  const summary = `Two rivers. ${paid2} paid slots are drawn one by one, the smallest together; the dry fork shows the same slots after ${r.change.text}. The same numbers are in the Gain and Lose lists.`;
  return `<svg class="river${unproven ? " unproven" : ""}" viewBox="0 0 ${shape.w} ${shape.h}" role="img" aria-label="${escapeText(summary)}" xmlns="http://www.w3.org/2000/svg">
${contours(shape, r.netuid % 7)}
${checking ? "" : `<g class="course dry">${bed(dry, "after")}${water(dry, "after", true, onto)}</g>`}
<g class="course main bank">${bed(main3, "before")}</g>
<g class="trunk">${bed(trunk, "before")}${water(trunk, "before", false)}</g>
<g class="course main">${water(main3, "before", unproven || missed)}</g>
${checking ? `<g class="course same">${water(main3, "before", true)}</g>` : ""}
<g class="mark"><circle cx="${f1(mark[0])}" cy="${f1(mark[1])}" r="10"/><text x="${f1(mark[0] - 18)}" y="${f1(mark[1] + 16)}" text-anchor="end">block ${Number(r.epochBlock).toLocaleString("en-US")}</text></g>
${names}${miss}
${shape.labels ? `<g class="labels">${labels(main3, shape, "main", 20, shape.h / 2 - 8, sharesOnly, checking)}</g>` : ""}${checking || !(shape.labels || shape.forkLabels) ? "" : `<g class="labels on-the-fork">${labels(dry, shape, "dry", shape.forkRoom?.top ?? shape.h / 2 + 26, shape.h - 10, sharesOnly, false, r.slots)}</g>`}
</svg>`;
}
var MOST_THREADS, at, steps, WIDE, f1, DASH, name, tip, change, whole2, turn, equalSign;
var init_river = __esm({
  "core/src/view/river.ts"() {
    "use strict";
    init_report();
    init_report_types();
    init_text();
    MOST_THREADS = 36;
    at = (p, t) => {
      const n2 = p.length - 1;
      const i = Math.min(n2 - 1, Math.floor(t * n2));
      const u = t * n2 - i;
      const q = (k) => p[Math.max(0, Math.min(n2, k))];
      const axis = (a) => {
        const [w, x, y, z] = [q(i - 1)[a], q(i)[a], q(i + 1)[a], q(i + 2)[a]];
        return 0.5 * (2 * x + (y - w) * u + (2 * w - 5 * x + 4 * y - z) * u * u + (3 * x - w - 3 * y + z) * u * u * u);
      };
      return [axis(0), axis(1)];
    };
    steps = (line, from, to, n2) => Array.from({ length: n2 + 1 }, (_, i) => {
      const on = (x2) => {
        const c = Math.max(0, Math.min(line.length - 1, x2));
        const k = Math.min(line.length - 2, Math.floor(c));
        const [a2, b2] = [line[k], line[k + 1]];
        return [a2[0] + (b2[0] - a2[0]) * (c - k), a2[1] + (b2[1] - a2[1]) * (c - k)];
      };
      const x = from + (to - from) * i / n2;
      const [a, b] = [on(x - 2), on(x + 2)];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { p: on(x), n: [-(b[1] - a[1]) / l, (b[0] - a[0]) / l], t: i / n2 };
    });
    WIDE = {
      w: 1124,
      h: 466,
      water: 68,
      trunk: [
        [-30, 108],
        [40, 122],
        [120, 88],
        [210, 112],
        [300, 178]
      ],
      main: [
        [300, 178],
        [392, 226],
        [500, 208],
        [640, 162],
        [790, 128],
        [892, 124]
      ],
      dry: [
        [300, 178],
        [330, 250],
        [405, 330],
        [500, 362],
        [650, 356],
        [790, 332],
        [888, 328]
      ],
      spread: 162,
      labels: 9,
      forkLabels: 6,
      names: { main: [476, 108], dry: [64, 418], same: [470, 306], size: 36 }
    };
    f1 = (n2) => n2.toFixed(1);
    DASH = "40 7 6 7 6 7 6 7";
    name = (t) => t.uid === "withheld" ? "to nobody" : t.uid === "rest" ? "the rest" : `${t.slot?.role.includes("validator") ? "validator" : t.slot?.role.includes("miner") ? "miner" : "slot"} ${t.uid}`;
    tip = (t, pct2) => `<title>${escapeText(name(t))}: ${t.before.toFixed(4)} \u2192 ${t.after.toFixed(4)} alpha (${pct2})</title>`;
    change = (t, sharesOnly) => percentText(
      { ...t, pct: t.before > 0 ? (t.after - t.before) / t.before * 100 : null },
      sharesOnly
    ).replace(/^x/, "\xD7");
    whole2 = (pct2) => pct2.replace(/\d{2,}\.\d+(?=%)/, (x) => Number(x) > 99 && Number(x) < 100 ? x : `${Math.round(Number(x))}`);
    turn = (i, of) => 1 - i / Math.max(1, of - 1);
    equalSign = (x, y, at2) => `<g class="equal" style="--at:${at2.toFixed(3)}"><circle cx="${f1(x)}" cy="${f1(y)}" r="9"/><path d="M${f1(x - 4)} ${f1(y - 2.4)}h8M${f1(x - 4)} ${f1(y + 2.4)}h8"/></g>`;
  }
});

// core/src/view/style.ts
var STYLE;
var init_style = __esm({
  "core/src/view/style.ts"() {
    "use strict";
    STYLE = `
:root{--bg:#D3E4BD;--open:#FCFDF8;--ink:#15201B;--muted:#4A5A50;--before:#0B62A8;--after:#7A2A8C;--gain:#1B6B3A;--loss:#B3201A;--rule:#A9713F;--line:#C9D6BB;
--display:"Alegreya",Georgia,serif;--body:"Alegreya Sans","Gill Sans",sans-serif;--data:"Azeret Mono",ui-monospace,monospace}
*{box-sizing:border-box}
html{background:var(--open)}
body{margin:0;color:var(--ink);font:17px/1.45 var(--body);font-variant-numeric:lining-nums tabular-nums;-webkit-text-size-adjust:100%}
h1,h2,h3{font-family:var(--display);font-weight:800;margin:0;line-height:1.1}
h2{font-size:22px}h3{font-size:17px;margin-top:14px}
p{margin:0 0 .5em}a{color:var(--before);transition:color .15s}small{font-size:14px;color:var(--muted);font-weight:400}
a:hover{color:var(--after);text-decoration-thickness:2px}a:active{color:var(--ink)}
button{transition:background-color .15s,color .15s,transform .08s}
button:not([disabled]):active{transform:translateY(1px) scale(.98)}
tbody tr:hover>td,tbody tr:hover>th{background:#eef4e4}
code{font:13px/1.5 var(--data);overflow-wrap:anywhere}
:focus-visible{outline:3px solid var(--after);outline-offset:2px}
.collar{display:flex;flex-wrap:wrap;align-items:center;gap:4px 34px;padding:12px 26px;border-bottom:1.6px solid var(--ink)}
.brand{font:italic 900 30px/1 var(--display);color:var(--after);text-decoration:none}
.brand:hover{color:var(--ink)}
.brand:active,.collar nav a:active{transform:translateY(1px)}
.collar .name{color:var(--muted)}
.outcome{padding:14px 26px 12px;border-bottom:1px solid var(--line)}
.outcome h1{font-size:clamp(25px,3.6vw,42px);letter-spacing:-.01em}
.outcome h1 .nobody{display:block}
.outcome h1 .who{font-size:.8em}
.outcome h1 .alpha{display:block;margin-top:4px;font-family:var(--body);font-weight:400;font-size:.6em;color:var(--muted)}
.outcome p{color:var(--muted);margin:6px 0 0}
.outcome .asked{color:var(--ink);margin:0 0 5px}
.loses{color:var(--loss)}.gains{color:var(--gain)}
.map{background:var(--bg);border-bottom:1.6px solid var(--ink);position:relative;touch-action:pan-y}
.river{display:block;width:100%;height:auto}
.river .contours{fill:none;stroke:var(--rule);opacity:.55;stroke-linecap:round}
.river .bed{fill:none;stroke:var(--bg)}
.river .thread{fill:none;stroke:var(--before)}
.river .dry .thread{stroke:var(--after)}
.river g[hidden]{display:none}
.river .tint{fill:none;stroke:#D3B4DB}
.river .main .tint{stroke:#A9C9E3}
.river .main .thread{transition:stroke-dasharray .35s ease calc(var(--i)*45ms)}
.river .mark circle{fill:#fff;stroke:var(--ink);stroke-width:2.5}
.river .mark text{font:700 15px var(--body);fill:var(--ink);stroke:var(--bg);stroke-width:5;paint-order:stroke}
.river .water-name{font-family:var(--display);font-style:italic;font-weight:900;stroke:var(--bg);stroke-width:7;stroke-linejoin:round;paint-order:stroke}
.river .on-main{fill:var(--before)}.river .on-fork,.river .on-dry{fill:var(--after)}
.river .labels text{font:700 16px var(--body);font-variant-numeric:lining-nums tabular-nums;stroke:var(--bg);stroke-width:5;stroke-linejoin:round;paint-order:stroke}
.river .labels .gains{fill:var(--gain)}.river .labels .loses{fill:var(--loss)}
.river .on-the-fork text{font-size:19px}
.river .labels .held{font-size:22px;font-weight:900}
.river .leader{fill:none;stroke:var(--ink);stroke-width:.8;opacity:.7}
.river .miss circle{fill:var(--loss)}.river .miss text{font:700 17px var(--body);fill:var(--loss);stroke:var(--bg);stroke-width:5;paint-order:stroke}
.river [data-uid].hot.thread{stroke:var(--ink)}
.river text.hot{text-decoration:underline}
.legend{display:flex;flex-wrap:wrap;gap:4px 20px;padding:6px 26px;font-size:14px;color:var(--muted);border-bottom:1px solid var(--line)}
.legend i{display:inline-block;width:34px;height:0;border-top:4px solid var(--before);vertical-align:middle;margin-right:6px}
.legend .fork i{width:52px;height:4px;border:0;background:linear-gradient(90deg,var(--after) 26px,transparent 26px 31px,var(--after) 31px 35px,transparent 35px 40px,var(--after) 40px 44px,transparent 44px 48px,var(--after) 48px)}
.results{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1.25fr) minmax(230px,.85fr)}
.results>*{padding:16px 20px 20px}
.bank{border-right:1px solid var(--line)}
.bank h2{margin-bottom:6px}.bank.gain h2{color:var(--gain)}.bank.loss h2{color:var(--loss)}
.slot-head,.slot>summary{display:grid;grid-template-columns:32px minmax(58px,1fr) 56px minmax(20px,48px) 56px 60px;gap:6px;align-items:center}
.slot>summary .role{font-size:15px;color:var(--muted)}
.slot-head{font-size:14px;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:3px}
.slot{border-bottom:1px solid var(--line)}
.slot>summary{min-height:32px;cursor:pointer;list-style:none;padding:3px 0}
.slot>summary::-webkit-details-marker{display:none}
.slot>summary:hover,.slot.hot>summary{background:#eef4e4}
.slot[open]>summary{font-weight:700}
.slot .role{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.amt{text-align:right}.pct{text-align:right;font-weight:700}
.gains .pct{color:var(--gain)}.loses .pct{color:var(--loss)}
.bar{height:13px;position:relative;display:block}
.bar i{position:absolute;top:0;bottom:0}
.gains .bar i{left:0;background:var(--gain)}.loses .bar i{right:0;background:var(--loss)}
.opened{padding:6px 0 12px;font-size:15px;color:var(--ink)}
.opened table{width:100%;border-collapse:collapse;font-size:14px}
.opened th{text-align:left;font-weight:400;padding:2px 0}
.opened thead th{color:var(--muted)}.opened thead th+th{text-align:right;padding-left:8px}
.opened td{text-align:right;padding:2px 0 2px 8px;border-top:1px solid var(--line)}
.opened th{border-top:1px solid var(--line)}
.opened tr.differs{font-weight:700}
.opened table+table{margin-top:10px}.why{margin:4px 0;color:var(--muted)}
.hotkey{margin:0 0 6px}
.more>summary{cursor:pointer;padding:8px 0;color:var(--before);min-height:32px}
.more>summary:hover{text-decoration:underline}
.none{color:var(--muted)}
.results>.tail{grid-column:1/-1;border-top:1px solid var(--line);margin:0;padding:8px 20px;color:var(--muted);font-size:15px}
.results>.pots{grid-column:1/-1;margin:0;padding:9px 26px;border-bottom:1px solid var(--line);font-size:16px;color:var(--muted)}
.pots span{display:inline-block;margin-left:14px;color:var(--ink)}
.pct small{display:block;font-weight:400;font-size:12px;line-height:1.05}
.trust h2{margin-bottom:0}.trust p,.trust ul{margin:2px 0 0}.trust ul{padding-left:18px}
.check{font-weight:700}.check.bad{color:var(--loss)}
.hash{color:var(--muted)}
.next{padding:14px 26px;border-top:1.6px solid var(--ink);font-size:20px;margin:0}
.repeat{padding:0 26px 22px;margin:0;color:var(--muted);font-size:15px}
/* the notes span the row: they come after the trust column, which keeps its place beside the lists */
@media (min-width:1100px){.results>.tail{order:1}}
@media (max-width:1099px){.results{grid-template-columns:1fr 1fr}.results>.trust{grid-column:1/-1;border-top:1px solid var(--line)}.bank.loss{border-right:0}}
@media (max-width:699px){
.results{grid-template-columns:1fr}.bank{border-right:0;border-bottom:1px solid var(--line)}
.slot-head,.slot>summary{grid-template-columns:34px minmax(52px,1fr) 52px 26px 52px 56px;gap:5px}
.slot>summary{min-height:44px}
.collar,.outcome,.next{padding-left:16px;padding-right:16px}.results>*{padding-left:16px;padding-right:16px}.legend,.repeat{padding-left:16px;padding-right:16px}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media print{.map{break-inside:avoid}.slot>summary:hover{background:none}}
`;
  }
});

// core/src/view/document.ts
function reportDocument(r, { fonts = "" } = {}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
<title>Dryfork: subnet ${Number(r.netuid)}, ${escapeText(r.change.text)}</title>
<style>${fonts}${STYLE}</style></head><body>
${collar(r)}
<main>
<section class="outcome"><p class="asked">${escapeText(plainChange(r))}</p><h1>${outcome(r)}</h1><p>${escapeText(r.notForecast)}</p></section>
<div class="map">${river(r)}</div>${LEGEND}
<div class="results">${banks(r, { limit: 40 })}${trust(r)}</div>
${nextLine(r)}${repeat(r)}
</main></body></html>
`;
}
var LEGEND;
var init_document = __esm({
  "core/src/view/document.ts"() {
    "use strict";
    init_report2();
    init_river();
    init_style();
    init_text();
    LEGEND = `<div class="legend"><span><i></i>mainnet stored it</span><span class="fork"><i></i>only the fork ran this</span><span>thread width: a slot's pay in alpha</span><span>contour lines are scenery</span></div>`;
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
    init_facts();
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
    init_replay();
    init_report();
    init_report_types();
    init_results();
    init_send();
    init_snapshot();
    init_store();
    init_tempo();
    init_upgrade();
    init_document();
    init_report2();
    init_river();
    init_style();
    init_text();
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
import {
  closeSync,
  constants,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeSync
} from "node:fs";
import { join as join2 } from "node:path";
import { hexToU8a as hexToU8a11, u8aToHex as u8aToHex10 } from "@polkadot/util";
import {
  cryptoWaitReady,
  encodeAddress,
  keyExtractSuri,
  keyFromPath,
  mnemonicToMiniSecret,
  sr25519PairFromSeed
} from "@polkadot/util-crypto";
async function devKey(name2) {
  await cryptoWaitReady();
  const { path } = keyExtractSuri(`${DEV_PHRASE}//${name2}`);
  return keyFromPath(sr25519PairFromSeed(mnemonicToMiniSecret(DEV_PHRASE)), path, "sr25519");
}
async function writeDevWallet(home) {
  const { publicKey, secretKey } = await devKey("Alice");
  const open = {
    accountId: u8aToHex10(publicKey),
    publicKey: u8aToHex10(publicKey),
    ss58Address: address(publicKey),
    cryptoType: 1,
    accountType: "standard",
    signingScheme: "sr25519"
  };
  const secret = { ...open, privateKey: u8aToHex10(asBtcliKey(secretKey)) };
  const folder2 = join2(home, ".bittensor", "wallets", DEV_WALLET);
  const files = [
    ["coldkey", secret],
    ["coldkeypub.txt", open],
    [join2("hotkeys", "default"), secret],
    [join2("hotkeys", "defaultpub.txt"), open]
  ];
  const ours = /* @__PURE__ */ new Set(["hotkeys", ...files.map(([name2]) => name2)]);
  for (const name2 of [...listed(folder2), ...listed(join2(folder2, "hotkeys")).map((n2) => join2("hotkeys", n2))])
    if (!ours.has(name2)) refuse(join2(folder2, name2), "is not a file of the public test wallet");
  const held = /* @__PURE__ */ new Map();
  try {
    for (const [name2] of files) {
      const fd = openOurs(join2(folder2, name2), open.ss58Address);
      if (fd !== void 0) held.set(name2, fd);
    }
    mkdirSync(join2(folder2, "hotkeys"), { recursive: true, mode: 448 });
    for (const [name2, value2] of files) {
      const fd = held.get(name2) ?? openSync(join2(folder2, name2), "wx", 384);
      held.set(name2, fd);
      ftruncateSync(fd);
      writeSync(fd, JSON.stringify(value2), 0);
    }
  } finally {
    for (const fd of held.values()) closeSync(fd);
  }
}
function refuse(file, why) {
  throw new Unsafe(`${file} ${why}. dryfork writes nothing there: give --wallet-home a new folder`);
}
function openOurs(file, ours) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    if (missing(e)) return;
    if (e.code === "ELOOP") refuse(file, "is a link");
    refuse(file, "cannot be opened");
  }
  try {
    if (lstatSync(file).isSymbolicLink()) refuse(file, "is a link");
    if (addressIn(fd) !== ours) refuse(file, "holds a key that is not the public test key");
    return fd;
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}
var DEV_PHRASE, DEV_WALLET, address, asBtcliKey, missing, listed, addressIn;
var init_dev_wallet = __esm({
  "cli/src/dev-wallet.ts"() {
    "use strict";
    init_src();
    DEV_PHRASE = "bottom drive obey lake curtain smoke basket hold race lonely fit walk";
    DEV_WALLET = "alice";
    address = (publicKey) => encodeAddress(typeof publicKey === "string" ? hexToU8a11(publicKey) : publicKey, 42);
    asBtcliKey = (secret) => {
      let scalar = 0n;
      for (let i = 31; i >= 0; i--) scalar = scalar << 8n | BigInt(secret[i]);
      scalar >>= 3n;
      const out = secret.slice();
      for (let i = 0; i < 32; i++, scalar >>= 8n) out[i] = Number(scalar & 255n);
      return out;
    };
    missing = (e) => e.code === "ENOENT";
    listed = (folder2) => {
      try {
        return readdirSync(folder2);
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
    };
    addressIn = (fd) => {
      try {
        return JSON.parse(readFileSync(fd, "utf8"))?.ss58Address;
      } catch {
        return;
      }
    };
  }
});

// cli/src/doctor.ts
import { statfs } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
async function diagnose(o) {
  const version = o.node ?? process.versions.node;
  const checks = [
    atLeast(version, NODE_NEEDED) ? { name: "Node", status: "ok", found: version } : {
      name: "Node",
      status: "fail",
      found: `${version}, older than ${NODE_NEEDED}`,
      next: `install Node ${NODE_NEEDED} or newer (for example: nvm install 22)`
    }
  ];
  const disk = async () => {
    const s = await statfs(homedir2());
    return s.bavail * s.bsize;
  };
  const free = o.freeBytes ?? await disk();
  checks.push(
    free >= DISK_NEEDED ? { name: "free disk", status: "ok", found: gb(free) } : {
      name: "free disk",
      status: "warn",
      found: `${gb(free)}, the cache of a few subnets needs about ${gb(DISK_NEEDED)}`,
      next: "free some space, or run with --no-cache (every run then reads everything again)"
    }
  );
  const started = Date.now();
  let timer;
  try {
    const head = await Promise.race([
      finalizedHead(o.guard),
      new Promise((_, fail) => {
        timer = setTimeout(() => fail(new Error("no answer in time")), o.within ?? 2e4);
      })
    ]);
    const seconds = (Date.now() - started) / 1e3;
    checks.push(
      o.waits.length ? {
        name: "public node",
        status: "warn",
        found: `throttling us: asked to wait ${o.waits.length} time${o.waits.length === 1 ? "" : "s"} (${o.waits.at(-1)})`,
        next: "wait a few minutes, or use the bundled snapshot: dryfork what-if --netuid 114 --split owner=18,validator=41,miner=rest --offline"
      } : {
        name: "public node",
        status: "ok",
        found: `${o.guard.endpoint} answered in ${seconds.toFixed(1)} s, finalized block ${head.number}`
      }
    );
  } catch (e) {
    checks.push({
      name: "public node",
      status: "fail",
      found: `${o.guard.endpoint}: ${e.message}`,
      next: "check the network, or use --endpoint <another archive node>, or --offline with the bundled snapshot"
    });
  } finally {
    clearTimeout(timer);
  }
  return checks;
}
var NODE_NEEDED, DISK_NEEDED, atLeast, gb, describeChecks, doctorCode;
var init_doctor = __esm({
  "cli/src/doctor.ts"() {
    "use strict";
    init_src();
    NODE_NEEDED = "22.18.0";
    DISK_NEEDED = 2 * 1024 ** 3;
    atLeast = (have, need) => {
      const [a, b] = [have, need].map((v) => v.replace(/^v/, "").split(".").map(Number));
      for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
      return true;
    };
    gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    describeChecks = (checks) => checks.map(
      (c) => `${c.status === "ok" ? "ok  " : c.status === "warn" ? "warn" : "FAIL"}  ${c.name}: ${c.found}${c.next ? `
      -> ${c.next}` : ""}`
    ).join("\n");
    doctorCode = (checks) => {
      const failed = checks.filter((c) => c.status === "fail");
      if (!failed.length) return 0;
      return failed.every((c) => c.name === "public node") ? 3 : 1;
    };
  }
});

// cli/src/html.ts
import { readFile as readFile2, writeFile as writeFile2 } from "node:fs/promises";
async function fontFaces(folder2) {
  const faces = await Promise.all(
    FACES.map(async ([family, weight, style, file]) => {
      const data = (await readFile2(new URL(`${file}.woff2`, folder2))).toString("base64");
      return `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url(data:font/woff2;base64,${data}) format("woff2")}`;
    })
  );
  return faces.join("");
}
async function writeHtml(file, report, folder2) {
  await writeFile2(file, reportDocument(report, { fonts: await fontFaces(folder2) }));
}
var FACES;
var init_html = __esm({
  "cli/src/html.ts"() {
    "use strict";
    init_src();
    FACES = [
      ["Alegreya", 800, "normal", "alegreya-latin-800-normal"],
      ["Alegreya", 900, "italic", "alegreya-latin-900-italic"],
      ["Alegreya Sans", 400, "normal", "alegreya-sans-latin-400-normal"],
      ["Alegreya Sans", 700, "normal", "alegreya-sans-latin-700-normal"],
      ["Azeret Mono", 400, "normal", "azeret-mono-latin-400-normal"]
    ];
  }
});

// cli/src/local-node.ts
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { APPLY_EXTRINSIC_ERROR, BuildBlockMode, inherentProviders } from "@acala-network/chopsticks-core";
import substrate from "@acala-network/chopsticks-core/rpc/substrate/index";
import { hexToU8a as hexToU8a12, stringCamelCase, stringToU8a as stringToU8a4, u8aConcat as u8aConcat5, u8aToHex as u8aToHex11 } from "@polkadot/util";
import { blake2AsU8a as blake2AsU8a2, decodeAddress } from "@polkadot/util-crypto";
import { WebSocketServer } from "ws";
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
  const genesis = u8aToHex11(blake2AsU8a2(u8aConcat5(stringToU8a4("dryfork"), hexToU8a12(f.hash)), 256));
  const now = f.layer;
  const edits = [];
  const edit = async (label, key2, value2) => {
    if (await stored2(now, key2) === value2) return;
    edits.push(await editOf(f, now, label, key2, value2, "both"));
    chain.head.pushStorageLayer().set(key2, value2 ?? "Deleted");
    now.apply([[key2, value2]]);
  };
  await edit("own genesis hash", f.entry("System.BlockHash").key(new Uint8Array(4)), genesis);
  const alice = await devKey("Alice");
  const bob = await devKey("Bob");
  for (const [name2, { publicKey }] of [
    ["Alice", alice],
    ["Bob", bob]
  ]) {
    const account = f.registry.createType("AccountInfo", {
      nonce: 0,
      providers: 1,
      data: { free: FUNDS }
    });
    await edit(`1,000 test TAO for ${name2}`, f.entry("System.Account").key(publicKey), account.toHex());
  }
  let ready = Promise.resolve();
  const loadAhead = () => {
    ready = loadNextBlock(f, { layer: now, block: chain.head.number }).catch(
      (e) => onStep?.(`could not load ahead, so the next block takes longer: ${e.message}`)
    );
  };
  await loadNextBlock(f);
  onStep?.(`loaded ${f.store.kv.size} values ${guard.cost}`);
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
    const [height, failed] = [chain.head.number, f.store.failures.length];
    const b = await chain.newBlock();
    if (chain.head.number === height)
      throw f.store.failures[failed] ?? new Error("the runtime could not build this block");
    now.apply(Object.entries(await b.storageDiff()));
    loadAhead();
    return b;
  };
  const produce = () => inTurn(async () => {
    if (chain.txPool.pendingExtrinsics.length) await newBlock();
  }).catch((e) => onStep?.(`a block could not be built: ${e.message}`));
  const who2 = async (name2) => {
    if (name2 === "owner") return ownerOf(f, now, netuid);
    const slot = /^(uid|coldkey):(\d+)$/.exec(name2);
    if (slot) {
      const hotkey = await stored2(now, f.entry("Keys").key(u16le(netuid), u16le(Number(slot[2]))));
      if (!hotkey) throw new Usage(`subnet ${netuid} has no slot ${slot[2]}`);
      if (slot[1] === "uid") return hotkey;
      return await stored2(now, f.entry("Owner").key(hexToU8a12(hotkey))) ?? hotkey;
    }
    try {
      return u8aToHex11(decodeAddress(name2));
    } catch {
      throw new Usage(`"${name2}" is not owner, uid:<slot>, coldkey:<slot> or an address`);
    }
  };
  const standing = async () => {
    const sub = u16le(netuid);
    const read2 = async (name2) => toNumber(await effective(f, now, name2, sub));
    const [tempo, last, asked, since, hides, ran] = await Promise.all(
      [
        "Tempo",
        "LastEpochBlock",
        "PendingEpochAt",
        "BlocksSinceLastStep",
        "CommitRevealWeightsEnabled",
        "LastMechansimStepBlock"
      ].map(read2)
    );
    const head = chain.head.number;
    const due = Math.min(last + tempo, asked > 0 ? asked : Infinity, head + tempo + 1 - since);
    return { head, tempo, hidden: hides !== 0, blocksLeft: Math.max(1, due - head), lastEpoch: ran };
  };
  const control2 = {
    dryfork_info: async () => ({ netuid, forkedAt: block, head: chain.head.number, genesis, edits }),
    /** one call as any key: no private key exists, only this fork's engine takes the placeholder signature */
    dryfork_as: async ({ from, call, args }) => {
      const sender = await who2(from);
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
      const at2 = (await b.extrinsics).indexOf(tx);
      const events = await stored2(now, f.entry("System.Events").key());
      return result(
        sender,
        call,
        at2 < 0 ? dropped.get(tx) ?? "the block did not take the transaction" : refusalIn(f, events, at2)
      );
    },
    /**
     * Bring the next epoch nearer by the chain's own means only: where weights are not hidden, the owner's
     * `trigger_epoch`, which fires after the chain's freeze window. Never a write to the schedule.
     */
    dryfork_jump: async () => {
      await ready;
      const before = await standing();
      const freeze = toNumber(await effective(f, now, "AdminFreezeWindow"));
      let refused = null;
      let route = "wait";
      if (!before.hidden && before.blocksLeft > freeze + 1) {
        const asked = await control2.dryfork_as({
          from: "owner",
          call: "subtensorModule.triggerEpoch",
          args: [netuid]
        });
        refused = asked.error;
        if (!refused) route = "trigger";
      }
      return { netuid, ...await standing(), lastEpoch: before.lastEpoch, route, refused };
    },
    /** one more block, with nobody's transaction but those already waiting */
    dryfork_block: async () => {
      await inTurn(newBlock);
      return standing();
    },
    /** let the published test key //Alice act for the owner, or set a validator's weights, by the chain's own means */
    dryfork_delegate: async ({ role }) => {
      const before = edits.length;
      const as = { account: "0x" };
      if (role === "owner") {
        as.account = await who2("owner");
        const e = f.entry("Proxy.Proxies");
        const key2 = e.key(hexToU8a12(as.account));
        const type = f.registry.createLookupType(e.valueTypeId);
        const old = await stored2(now, key2);
        const had = old ? f.registry.createType(type, hexToU8a12(old)) : null;
        const list3 = had ? had[0].toJSON() : [];
        if (!list3.some((d) => address(decodeAddress(d.delegate)) === address(alice.publicKey))) {
          const all = [...list3, { delegate: address(alice.publicKey), proxyType: "Owner", delay: 0 }];
          const value2 = f.registry.createType(type, [all, had ? had[1].toString() : 0]);
          await edit("Alice may act for the owner (proxy type 'Owner')", key2, value2.toHex());
        }
      } else {
        const uid = /^uid:(\d+)$/.exec(role)?.[1] ?? (role === "validator" ? "" : void 0);
        if (uid === void 0) throw new Usage("delegate takes owner, validator or uid:<slot>");
        as.uid = uid === "" ? await largestValidator(f, now, netuid) : Number(uid);
        as.account = await who2(`uid:${as.uid}`);
        const key2 = f.entry("MechWeightDelegate").key(u16le(netuid), hexToU8a12(as.account));
        await edit(`Alice may set the weights of slot ${as.uid}`, key2, u8aToHex11(alice.publicKey));
        const wait = f.entry("WeightsSetRateLimit").key(u16le(netuid));
        if (toNumber(await effective(f, now, "WeightsSetRateLimit", u16le(netuid))))
          await edit("no wait between two sets of weights", wait, u8aToHex11(u64le(0)));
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
      const run2 = Object.hasOwn(control2, method) ? control2[method] : void 0;
      if (!run2) throw rpcError(NOT_FOUND, `Method not found: ${method}`);
      return run2(params ?? {});
    }
    const name2 = method === "account_nextIndex" ? "system_accountNextIndex" : method;
    let p = Array.isArray(given) ? given : [];
    if (name2 === "rpc_methods")
      return { version: 1, methods: [...Object.keys(handlers), "account_nextIndex"].sort() };
    if (name2 === "chain_getBlockHash" && isZero(p[0])) return genesis;
    if (!Object.hasOwn(handlers, name2)) throw rpcError(NOT_FOUND, `Method not found: ${method}`);
    if (name2 === "state_call" && typeof p[1] === "string" && !p[1].startsWith("0x"))
      p = [p[0], `0x${p[1]}`, ...p.slice(2)];
    const out = await handlers[name2]({ chain }, p, subs);
    if (name2 === "state_getRuntimeVersion" && p[0] && !out)
      throw rpcError(
        UNCOVERED,
        `nothing is known here about block ${p[0]}. Offline, the snapshot holds nothing from before the fork: make one call on the fork first, or start it without --offline`
      );
    if (name2.startsWith("author_submit")) void produce();
    return out ?? null;
  };
  const server = createServer((_, r) => r.writeHead(405).end());
  const sockets = new WebSocketServer({
    server,
    maxPayload: 1 << 27,
    // a web page can open a socket to this machine; browsers always name the page's origin
    verifyClient: ({ req }) => req.headers.origin === void 0 || origins.includes(req.headers.origin)
  });
  sockets.on("error", () => {
  });
  sockets.on("connection", (ws) => {
    ws.on("error", () => ws.terminate());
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
        const code2 = typeof e.code === "number" ? e.code : e instanceof Usage ? -32602 : e instanceof OfflineRead ? UNCOVERED : 1;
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
    server.once(
      "error",
      (e) => fail(
        e.code === "EADDRINUSE" ? new Usage(`port ${o.port} is in use; leave out --port for any free one`) : e
      )
    );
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
var LOOPBACK, REAL_NODE_PORT, FUNDS, NOT_FOUND, UNCOVERED, isZero, rpcError;
var init_local_node = __esm({
  "cli/src/local-node.ts"() {
    "use strict";
    init_src();
    init_dev_wallet();
    LOOPBACK = "127.0.0.1";
    REAL_NODE_PORT = 9944;
    FUNDS = 1000000000000n;
    NOT_FOUND = -32601;
    UNCOVERED = -32001;
    isZero = (n2) => {
      const one = Array.isArray(n2) && n2.length === 1 ? n2[0] : n2;
      return one === 0 || typeof one === "string" && /^0x0+$/.test(one);
    };
    rpcError = (code2, message) => Object.assign(new Error(message), { code: code2 });
  }
});

// cli/src/proof-list.ts
import { createHash as createHash2 } from "node:crypto";
import { appendFileSync, existsSync, readFileSync as readFileSync2 } from "node:fs";
function pickRows(list3, { row, set }) {
  if (row !== void 0) {
    const found = list3.find((r) => r.id === row.toUpperCase());
    if (!found) throw new Usage(`there is no row ${row}: they are C1 to C18, M1 to M6 and 1 to 117`);
    return [found];
  }
  const wanted = (set ?? "").toUpperCase();
  if (!PROOF_SETS.includes(wanted)) throw new Usage("--set takes C, M, R, H or J");
  return list3.filter((r) => r.set === wanted);
}
async function runRow(r, o) {
  const { guard, version } = o;
  const rest = { ...o.cache && { cache: o.cache }, ...o.onStep && { onStep: o.onStep } };
  const started = Date.now();
  const [requests, throttled] = [guard.requests, guard.throttled];
  const base = {
    version: 1,
    row: r.id,
    set: r.set,
    netuid: r.row.netuid,
    block: "epoch" in r.row ? r.row.epoch : r.row.block
  };
  const cost = () => ({
    seconds: (Date.now() - started) / 1e3,
    requests: guard.requests - requests,
    throttled: guard.throttled - throttled,
    startedAt: new Date(started).toISOString(),
    dryfork: version
  });
  try {
    if ("epoch" in r.row) {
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
      "proof-changes-v1.json": "daa98f706020a770e46845f0c5f1bbd1068b0999d45362cc7e7b5bed5c775e00",
      "proof-mechanisms-v1.json": "c456f0c7dae38d9a98d046daa94a1e5732690c5831c0e92e64d6344829e51948"
    };
    PROOF_SETS = ["C", "M", "R", "H", "J"];
    read = (name2, folder2) => {
      const bytes = readFileSync2(new URL(name2, folder2));
      const hash = createHash2("sha256").update(bytes).digest("hex");
      if (hash !== LISTS[name2]) throw new Integrity(`evidence/${name2} was changed: its SHA-256 is ${hash}`);
      return JSON.parse(bytes.toString()).rows;
    };
    proofList = (folder2) => [
      ...read("proof-changes-v1.json", folder2).map((row, i) => ({
        id: `C${i + 1}`,
        set: "C",
        row
      })),
      ...read("proof-mechanisms-v1.json", folder2).map((row, i) => ({
        id: `M${i + 1}`,
        set: "M",
        row
      })),
      ...read("proof-epochs-v1.json", folder2).map((row) => ({ id: String(row.row), set: row.set, row }))
    ];
    isEqual = (l) => !["different", "could not run"].includes(l.verdict);
    describeLine = (l) => `${l.row.padStart(4)}  subnet ${String(l.netuid).padStart(3)}  block ${l.block}  ${l.verdict}${l.entries === void 0 ? "" : `: ${l.equal} of ${l.entries} values, ${l.movedEqual} of ${l.moved} moved`}${l.realChange ? `; ${l.realChange.text} changed ${l.realChange.changedEntries}` : ""}${l.why ? `: ${l.why}` : ""}  (${l.seconds.toFixed(0)} s)`;
    finished = (file) => {
      if (!existsSync(file)) return /* @__PURE__ */ new Map();
      const lines = readFileSync2(file, "utf8").split("\n").filter(Boolean);
      return new Map(
        lines.map((l) => JSON.parse(l)).filter((l) => l.verdict !== "could not run").map((l) => [l.row, l])
      );
    };
    append = (file, line) => appendFileSync(file, `${JSON.stringify(line)}
`);
  }
});

// cli/src/fence.ts
import { spawnSync } from "node:child_process";
import { existsSync as existsSync2, realpathSync } from "node:fs";
import { connect, createServer as createServer2 } from "node:net";
import { tmpdir } from "node:os";
import { join as join3 } from "node:path";
async function openFence(port, folder2, system = process.platform) {
  if (system === "darwin") {
    const wrap2 = (c) => [SANDBOX, "-p", profile(port), ...c];
    if (!existsSync2(SANDBOX) || !works(wrap2(["/usr/bin/true"]))) return void 0;
    return { by: "the macOS sandbox", wrap: wrap2, close: () => {
    } };
  }
  if (system !== "linux") return void 0;
  const door = join3(folder2, "fork.sock");
  const wrap = (c) => [
    "unshare",
    "--user",
    "--map-root-user",
    "--net",
    "--",
    process.execPath,
    "-e",
    INSIDE,
    "--",
    String(port),
    door,
    ...c
  ];
  if (!works(wrap([]))) return void 0;
  const relay = createServer2((a) => {
    const b = connect(port, "127.0.0.1");
    a.on("error", () => b.destroy());
    b.on("error", () => a.destroy());
    a.pipe(b);
    b.pipe(a);
  });
  await new Promise((ok, fail) => {
    relay.on("error", fail);
    relay.listen(door, ok);
  });
  return { by: "a Linux network namespace", wrap, close: () => relay.close() };
}
var SANDBOX, profile, INSIDE, works;
var init_fence = __esm({
  "cli/src/fence.ts"() {
    "use strict";
    SANDBOX = "/usr/bin/sandbox-exec";
    profile = (port) => `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:${port}") (remote unix-socket (subpath ${JSON.stringify(realpathSync(tmpdir()))})))`;
    INSIDE = `
const { spawn, spawnSync } = require('node:child_process')
const { connect, createServer } = require('node:net')
const [port, door, ...command] = process.argv.slice(1)
const up = spawnSync('ip', ['link', 'set', 'lo', 'up'])
if (up.status !== 0) { console.error('dryfork: loopback did not come up inside the fence'); process.exit(5) }
const relay = createServer((a) => {
  const b = connect(door)
  a.on('error', () => b.destroy()); b.on('error', () => a.destroy())
  a.pipe(b); b.pipe(a)
})
relay.listen(Number(port), '127.0.0.1', () => {
  if (!command.length) process.exit(0)
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit' })
  child.on('error', (e) => { console.error('dryfork: ' + e.message); process.exit(1) })
  child.on('exit', (c) => process.exit(c ?? 1))
})`;
    works = (command2) => spawnSync(command2[0], command2.slice(1), { stdio: "ignore", timeout: 1e4 }).status === 0;
  }
});

// cli/src/run.ts
import { spawn } from "node:child_process";
import { existsSync as existsSync3, mkdirSync as mkdirSync2, mkdtempSync, readdirSync as readdirSync2, readFileSync as readFileSync3, rmSync, writeFileSync } from "node:fs";
import { homedir as homedir3, tmpdir as tmpdir2 } from "node:os";
import { basename, delimiter, join as join4, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
function announce(n2) {
  mkdirSync2(folder(), { recursive: true, mode: 448 });
  const file = join4(folder(), `${n2.port}.json`);
  const { url, port, token, netuid, genesis, forkedAt } = n2;
  const running = { url, port, token, netuid, pid: process.pid, genesis, forkedAt };
  writeFileSync(file, JSON.stringify(running), { mode: 384 });
  return () => rmSync(file, { force: true });
}
function findRunning(port) {
  const files = existsSync3(folder()) ? readdirSync2(folder()).filter((f) => f.endsWith(".json")) : [];
  const nodes = files.flatMap((f) => {
    const n2 = JSON.parse(readFileSync3(join4(folder(), f), "utf8"));
    if (alive(n2.pid)) return [n2];
    rmSync(join4(folder(), f), { force: true });
    return [];
  });
  const wanted = port === void 0 ? nodes : nodes.filter((n2) => n2.port === port);
  if (!wanted.length)
    throw new Usage(
      `no local node is running${port ? ` on port ${port}` : ""}: start one with "dryfork up --netuid <n>"`
    );
  if (wanted.length > 1)
    throw new Usage(
      `${wanted.length} local nodes are running: say which with --port ${wanted.map((n2) => n2.port).join(" or ")}`
    );
  return wanted[0];
}
function control(n2, method, params = {}) {
  return new Promise((done, fail) => {
    const ws = new WebSocket(n2.url);
    ws.on("error", (e) => fail(new Error(`the local node does not answer: ${e.message}`)));
    ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [n2.token, params] })));
    ws.on("close", () => fail(new Error("the local node closed the connection")));
    ws.on("message", (raw) => {
      const { result, error } = JSON.parse(String(raw));
      if (error)
        fail(
          error.code === -32602 ? new Usage(error.message) : error.code === UNCOVERED ? new OfflineRead(error.message) : new Error(error.message)
        );
      else done(result);
      ws.terminate();
    });
  });
}
function checkCommand(command2, url) {
  if (!command2[0])
    throw new Usage('run needs a command after "--", for example: dryfork run -- btcli subnets list');
  const shell = /^(ba|z|da|k|fi)?sh$/.test(basename(command2[0]));
  const words = shell ? command2.flatMap((a) => a.split(/[\s;&|()"']+/).filter(Boolean)) : command2;
  words.forEach((word, i) => {
    const flag = isPython(word) && skipsStartup(words.slice(i + 1));
    if (flag)
      throw new Unsafe(
        `"${word} ${flag}" skips Python's start-up files, and with them the guard that keeps this program on its fork`
      );
  });
  if (!words.some((w) => BTCLI.test(w))) return;
  const parts = shell ? command2.flatMap((a) => a.split(/[;&|()]+/)).map((a) => a.split(/[\s"']+/)) : [command2];
  for (const part of parts) {
    const at2 = part.findIndex((w) => BTCLI.test(w));
    const together = at2 < 0 ? void 0 : part.slice(at2 + 1).find((w) => /^-(?![npwH])[A-Za-z]+[npwH]/.test(w));
    if (together)
      throw new Unsafe(`${together}: inside "dryfork run", write each short option of btcli on its own`);
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const [, name2, inline] = /^(--[^=]+)=(.*)$/s.exec(word) ?? /^(-[npwH])=?(.+)$/s.exec(word) ?? [word, word, void 0];
    const value2 = inline ?? words[i + 1] ?? "";
    if (NETWORKS.includes(name2) && value2 !== url)
      throw new Unsafe(`${name2} ${value2}: inside "dryfork run" a program may only use its fork, ${url}`);
    if (FALLBACKS.includes(name2) && value2 !== "none")
      throw new Unsafe(`${name2} ${value2}: a second endpoint would be the real chain`);
    if (WALLETS.includes(name2))
      throw new Unsafe(
        `${name2} ${value2}: dryfork does not open a wallet of yours. A real key has no place on a fork; use the test wallet "${DEV_WALLET}"`
      );
    if (NAMES.includes(name2) && /[/\\~]/.test(value2))
      throw new Unsafe(
        `${name2} ${value2}: a wallet is named here, not a path. The test wallet is "${DEV_WALLET}"`
      );
    if (REAL_KEYS.test(name2))
      throw new Unsafe(
        `${name2}: this signs with a real key. On the fork, use the test wallet "${DEV_WALLET}"`
      );
  }
}
function checkFirstLine(program) {
  const found = program.includes("/") ? resolve(program) : (process.env.PATH ?? "").split(delimiter).map((d) => join4(d, program)).find((p) => existsSync3(p));
  if (!found || !existsSync3(found)) throw new Usage(`there is no program called ${program}`);
  const first = readFileSync3(found).subarray(0, 512).toString("latin1").split("\n")[0];
  if (!first.startsWith("#!") || !/python|pypy/.test(first)) return { python: PYTHON.test(program) };
  const words = first.split(/\s+/);
  const flag = skipsStartup(words.slice(words.findIndex((w) => /(python|pypy)[\d.]*$/.test(w)) + 1));
  if (flag)
    throw new Unsafe(
      `${found} starts Python with ${flag}, which skips the guard. Run it as: dryfork run -- python ${found}`
    );
  return { python: true };
}
function safeEnvironment(n2, home, report, from = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(from)) if (v !== void 0 && !/^(BT_|DRYFORK_)/i.test(k)) env[k] = v;
  const old = from.HOME ?? homedir3();
  for (const [name2, at2] of [
    ["PYENV_ROOT", ".pyenv"],
    ["PYTHONUSERBASE", ".local"]
  ])
    if (!env[name2] && existsSync3(join4(old, at2))) env[name2] = join4(old, at2);
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join4(home, ".config"),
    PYTHONPATH: [STARTUP, env.PYTHONPATH].filter(Boolean).join(delimiter),
    DRYFORK_ALLOW: `127.0.0.1:${n2.port}`,
    DRYFORK_REPORT: report,
    BT_NETWORK: n2.url,
    BT_CHAIN_ENDPOINT: n2.url,
    BT_FALLBACK_ENDPOINTS: "none",
    BT_ARCHIVE_ENDPOINTS: "none"
  };
}
async function runGuarded(command2, n2, { fenced = true } = {}) {
  checkCommand(command2, n2.url);
  if (!STARTUP) throw new Unsafe("the Python guard is missing from this install, so nothing is started");
  const { python } = checkFirstLine(command2[0]);
  const home = mkdtempSync(join4(tmpdir2(), "dryfork-home-"));
  const fence = fenced ? await openFence(n2.port, home) : void 0;
  if (fence && !python) console.error(`dryfork: ${fence.by} holds ${command2[0]} to this fork, ${n2.url}`);
  if (!fence && !python)
    console.error(
      `dryfork: ${command2[0]} is not a Python program${fenced ? " and this system offers no fence" : ""}: only Python that it starts is guarded, and it can reach any address itself`
    );
  try {
    await writeDevWallet(home);
    const report = join4(home, "guard.txt");
    const env = safeEnvironment(n2, home, report);
    const [program, ...args] = fence ? fence.wrap(command2) : command2;
    const child = spawn(program, args, { env, stdio: "inherit" });
    const code2 = await new Promise((done, fail) => {
      child.on("error", fail);
      child.on("exit", (c) => done(c ?? 1));
    });
    const lines = existsSync3(report) ? readFileSync3(report, "utf8").split("\n").filter(Boolean) : [];
    if (!lines.includes("loaded") && (python || !fence))
      console.error(
        "dryfork: this program is not guarded: no Python guard reported in, so it was free to reach any address"
      );
    const refused = new Set(lines.filter((l) => l !== "loaded"));
    for (const line of refused) console.error(`dryfork: ${line}`);
    return refused.size || python && !lines.includes("loaded") ? 5 : code2;
  } finally {
    fence?.close();
    rmSync(home, { recursive: true, force: true });
  }
}
var folder, alive, NETWORKS, FALLBACKS, WALLETS, NAMES, BTCLI, REAL_KEYS, isPython, skipsStartup, PYTHON, STARTUP;
var init_run = __esm({
  "cli/src/run.ts"() {
    "use strict";
    init_src();
    init_dev_wallet();
    init_fence();
    init_local_node();
    folder = () => process.env.DRYFORK_RUN ?? join4(homedir3(), ".cache", "dryfork", "run");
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
    WALLETS = ["--wallet-path", "--wallet.path", "-p"];
    NAMES = [
      "--wallet",
      "--wallet.name",
      "--wallet-name",
      "--pq-wallet-name",
      "--wallet-hotkey",
      "-w",
      "-H"
    ];
    BTCLI = /(^|\/)btcli(\.exe)?$|^bittensor(\.cli.*)?$/;
    REAL_KEYS = /^--(signer|signer-address|ledger|ledger-.+|extension-.+|macos-password|keychain-password|wallet-password.*|pq-wallet-password.*)$/;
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
    PYTHON = /(^|\/)(python|pypy)[\d.]*$/;
    STARTUP = ["../../python/src/dryfork/startup", "../python/src/dryfork/startup"].map((p) => fileURLToPath(new URL(p, import.meta.url))).find(existsSync3);
  }
});

// cli/src/snapshots.ts
import { existsSync as existsSync4 } from "node:fs";
import { mkdir as mkdir2, readFile as readFile3, writeFile as writeFile3 } from "node:fs/promises";
import { homedir as homedir4 } from "node:os";
import { join as join5 } from "node:path";
import { gunzipSync as gunzipSync2 } from "node:zlib";
async function readSnapshot(folder2) {
  if (!existsSync4(join5(folder2, "manifest.json"))) throw new Usage(`there is no snapshot in ${folder2}`);
  const manifest = JSON.parse(await readFile3(join5(folder2, "manifest.json"), "utf8"));
  const snapshot = await openSnapshot(manifest, await readFile3(join5(folder2, "state.bin.gz")));
  const runtime = join5(folder2, RUNTIME_FILE);
  if (existsSync4(runtime)) {
    await addRuntime(manifest, snapshot, gunzipSync2(await readFile3(runtime)));
    snapshot.partial = true;
  }
  return { manifest, snapshot };
}
async function runOne(text2, netuid, block, guard) {
  const shared2 = { netuid, block, guard };
  if (text2 === CONTROL) {
    const p = await proveEpoch(shared2);
    return `${p.verdict}: ${p.equal} of ${p.entries} values, ${p.movedEqual} of ${p.moved} moved`;
  }
  if (text2 === SENDING) {
    const f = await openFork({ block: block - 5, guard });
    const said = await Promise.all(
      ["--split miner=33,validator=rest", "--set activity_cutoff_factor=1000"].map(
        (c) => sendableFrom(guard, f, netuid, parseChange(c), block - 5)
      )
    );
    return said.map((s) => `${s?.status} ${s?.fromBlock}, then ${s?.wait}`).join("; ");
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
    return `control ${r.control.equal} of ${r.control.entries}; ${down} slots lose, ${moved.length - down} gain; paid ${r.slots.reduce((n2, s) => n2 + s.after, 0).toFixed(6)} alpha after the change; ${r.send ? `send: ${r.send.status}` : "not a call"}`;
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
  const name2 = await subnetName(e.f, netuid);
  const runs = [];
  for (const text2 of [
    CONTROL,
    ...await offeredChanges(e),
    ...await otherChanges(e),
    ...o.localNode ? [SENDING, NODE] : []
  ]) {
    const result = await runOne(text2, netuid, block, guard);
    onStep(`${text2}: ${result}`);
    runs.push({ text: text2, result });
  }
  const { manifest, file } = await sealSnapshot(recorder, {
    netuid,
    subnetName: name2,
    block,
    blockHash: e.real.hash,
    spec: e.f.spec,
    head: (await finalizedHead(guard)).number,
    runs
  });
  const wrong = await runOffline(manifest, await openSnapshot(manifest, file), onStep);
  if (wrong.length) throw new Error(`the snapshot answers otherwise than the chain: ${wrong.join("; ")}`);
  await mkdir2(folder2, { recursive: true });
  await writeFile3(join5(folder2, "state.bin.gz"), file);
  await writeFile3(join5(folder2, "manifest.json"), `${JSON.stringify(manifest, null, 2)}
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
  const get2 = async (name2) => {
    const r = await fetch(`${from.replace(/\/$/, "")}/${name2}`);
    if (!r.ok) throw new Usage(`${from}/${name2} answered ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const manifest = JSON.parse(new TextDecoder().decode(await get2("manifest.json")));
  const file = await get2("state.bin.gz");
  const snapshot = await openSnapshot(manifest, file);
  const whole3 = [...snapshot.states].some(
    ([hash, s]) => hash !== manifest.blockHash && s.kv.has(RUNTIME_CODE)
  );
  const runtime = whole3 ? void 0 : await get2(`../runtime-${manifest.spec}.wasm.gz`);
  if (runtime) await addRuntime(manifest, snapshot, gunzipSync2(runtime));
  await mkdir2(folder2, { recursive: true });
  await writeFile3(join5(folder2, "state.bin.gz"), file);
  if (runtime) await writeFile3(join5(folder2, RUNTIME_FILE), runtime);
  await writeFile3(join5(folder2, "manifest.json"), `${JSON.stringify(manifest, null, 2)}
`);
  return manifest;
}
var RUNTIME_FILE, SERVED_SUBNETS, SERVED, servedAt, pulledTo, CONTROL, NODE, SENDING, describeSnapshot;
var init_snapshots = __esm({
  "cli/src/snapshots.ts"() {
    "use strict";
    init_src();
    init_dev_wallet();
    init_local_node();
    init_run();
    RUNTIME_FILE = "runtime.wasm.gz";
    SERVED_SUBNETS = [114, 44, 80, 13, 107, 64, 51, 8, 4, 1];
    SERVED = Object.fromEntries(
      SERVED_SUBNETS.map((n2) => [n2, `https://dryfork.edycu.dev/data/${n2}`])
    );
    servedAt = (netuid) => SERVED[netuid];
    pulledTo = (netuid) => join5(process.env.DRYFORK_SNAPSHOTS ?? join5(homedir4(), ".cache", "dryfork", "snapshots"), String(netuid));
    CONTROL = "unchanged";
    NODE = "local node";
    SENDING = "sending five blocks before the epoch";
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
import { existsSync as existsSync5, readFileSync as readFileSync4 } from "node:fs";
import { basename as basename2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { parseArgs } from "node:util";
async function callAs(node, who2, [call, ...args], json) {
  if (!call) throw new Usage("as needs a call: dryfork as owner -- adminUtils.sudoSetTempo 114 360");
  const values = args.map((a) => {
    try {
      return /^\d{16,}$/.test(a) ? a : JSON.parse(a);
    } catch {
      return a;
    }
  });
  const r = await control(node, "dryfork_as", { from: who2, call, args: values });
  if (json) console.log(JSON.stringify(r, null, 2));
  if (r.error) throw new ChainRefused(`${r.call} from ${r.from}`, r.error);
  if (!json) console.log(`${r.call} from ${r.from} went through in block ${r.block} of the fork.`);
  return 0;
}
async function jump(node, json) {
  const start = await control(node, "dryfork_jump");
  const say = (text2) => console.error(`  ${text2}`);
  if (start.route === "trigger")
    say(`the owner asked for an epoch (trigger_epoch): the chain runs it after its freeze window`);
  else if (start.hidden)
    say(
      `subnet ${start.netuid} hides weights until they are revealed, so the chain will not run its epoch early`
    );
  else if (start.refused) say(`the chain refused to run an epoch early: ${start.refused}`);
  say(`${start.blocksLeft} block${start.blocksLeft === 1 ? "" : "s"} to build; each takes seconds`);
  if (start.blocksLeft > 30) say(`"dryfork what-if" answers on the last real epoch without this wait`);
  let at2 = start;
  for (let built = 1; at2.lastEpoch === start.lastEpoch; built++) {
    if (built > start.blocksLeft + PUT_OFF2)
      throw new NoEpoch(`the epoch of subnet ${start.netuid} did not run by block ${at2.head}`);
    at2 = await control(node, "dryfork_block");
    say(`block ${at2.head} (${built} of ${start.blocksLeft})`);
  }
  const done = { netuid: start.netuid, epochBlock: at2.lastEpoch, head: at2.head, route: start.route };
  if (json) console.log(JSON.stringify(done, null, 2));
  else console.log(`The epoch of subnet ${done.netuid} ran in block ${done.epochBlock} of the fork.`);
  return 0;
}
async function doctor(endpoint, json) {
  const waits = [];
  const guard = new Guard({ ...endpoint && { endpoint }, onWait: (_, why) => waits.push(why) });
  try {
    const checks = await diagnose({ guard, waits });
    console.log(json ? JSON.stringify(checks, null, 2) : describeChecks(checks));
    return doctorCode(checks);
  } finally {
    await guard.close();
  }
}
async function delegate(node, role, json) {
  const r = await control(node, "dryfork_delegate", {
    role
  });
  const command2 = r.uid === void 0 ? `dryfork run -- btcli tx set-hyperparameter --netuid ${node.netuid} --name <name> --value <value> -w ${DEV_WALLET} --proxy-for ${r.account} --no-mev-shield` : `dryfork run -- python <your script>   # SetWeights(netuid=${node.netuid}, ..., for_hotkey="${r.account}"), signed by wallet "${DEV_WALLET}"`;
  if (json) console.log(JSON.stringify({ ...r, command: command2 }, null, 2));
  else {
    console.log(`Edits we made on the fork:${r.edits.length ? "" : " none, this was in place already"}`);
    for (const e of r.edits) console.log(`  ${e.label}  (${e.name})`);
    console.log(`
Now the test wallet can act for ${r.account}:
  ${command2}`);
  }
  return 0;
}
async function up(o) {
  const { at: at2 = o.keptEpoch === void 0 ? "latest" : "last-epoch", keptEpoch, ...rest } = o;
  let block;
  if (keptEpoch !== void 0) {
    if (at2 !== "last-epoch" && at2 !== String(keptEpoch - 1))
      throw new Usage(
        `offline, the snapshot forks only just before its epoch: leave out --at, or use --at ${keptEpoch - 1}`
      );
    block = keptEpoch - 1;
  } else {
    const last = await lastEpoch(o.guard, o.netuid);
    block = at2 === "latest" ? last.head : at2 === "last-epoch" ? last.block - 1 : wholeNumber("at", at2);
  }
  const node = await startNode({ ...rest, block });
  const forget = announce(node);
  console.log(`Local node ready: ${node.url}
  A fork of mainnet after block ${node.forkedAt}, runtime ${node.spec}, with its own genesis hash: a signature made here is worth nothing there.
  Edits we made: ${node.edits.map((e) => e.label).join("; ")}

  dryfork run -- btcli subnets list                     btcli and the SDK; their sockets reach this fork only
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
    const url = from ?? servedAt(netuid);
    if (!url)
      throw new Usage(
        `snapshot pull needs --from <url>: the page serves no state of subnet ${netuid}, only of ${SERVED_SUBNETS.join(", ")}`
      );
    console.log(`Kept in ${folder2}: ${describeSnapshot(await pullSnapshot(url, folder2))}`);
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
      mode: { type: "string" },
      blocks: { type: "string" },
      ...Object.fromEntries(CHANGES.map((c) => [c, { type: "string", multiple: true }])),
      "fail-if-loss": { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      wasm: { type: "string" },
      "no-migrations": { type: "boolean" },
      row: { type: "string" },
      out: { type: "string" },
      at: { type: "string" },
      port: { type: "string" },
      "no-fence": { type: "boolean" },
      snapshot: { type: "string" },
      offline: { type: "boolean" },
      "local-node": { type: "boolean" },
      "allow-origin": { type: "string", multiple: true },
      "wallet-home": { type: "string" },
      endpoint: { type: "string" },
      json: { type: "boolean" },
      html: { type: "string" },
      "no-cache": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" }
    }
  });
  if (values.version) {
    console.log(JSON.parse(readFileSync4(PACKAGE, "utf8")).version);
    return 0;
  }
  if (values.help || !positionals.length) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  const [command2, second, ...rest] = positionals;
  const kinds = {
    snapshot: 1,
    replay: 1,
    as: 1,
    delegate: 1,
    jump: 0,
    doctor: 0,
    up: 0,
    run: 0,
    prove: 0,
    upgrade: 0,
    "what-if": 0
  };
  const takes = Object.hasOwn(kinds, command2) ? kinds[command2] : -1;
  if (takes < 0 || rest.length || second !== void 0 !== (takes === 1))
    throw new Usage(`unknown command: ${positionals.join(" ")}`);
  if (cut >= 0 && command2 !== "run" && command2 !== "as")
    throw new Usage(`${command2} takes nothing after "--"`);
  const known = [...OPTIONS[command2], "help", "version"];
  const foreign = Object.keys(values).filter((k) => !known.includes(k));
  if (foreign.length) throw new Usage(`${command2} has no option ${foreign.map((k) => `--${k}`).join(", ")}`);
  const port = values.port === void 0 ? void 0 : wholeNumber("port", values.port);
  if (command2 === "run") return runGuarded(theirs, findRunning(port), { fenced: !values["no-fence"] });
  if (command2 === "jump") return jump(findRunning(port), values.json);
  if (command2 === "doctor") return doctor(values.endpoint, values.json);
  if (command2 === "as" || command2 === "delegate") {
    const node2 = findRunning(port);
    return command2 === "as" ? callAs(node2, second, theirs, values.json) : delegate(node2, second, values.json);
  }
  const listed2 = command2 === "prove" && (values.row !== void 0 || values.set !== void 0);
  const rows = listed2 ? pickRows(proofList(new URL("evidence/", PACKAGE)), {
    ...values.row !== void 0 && { row: values.row },
    ...values.set?.[0] !== void 0 && { set: values.set[0] }
  }) : [];
  const past = command2 === "replay" ? Number(second) : void 0;
  if (past !== void 0 && !(/^\d+$/.test(second) && past > 1))
    throw new Usage(`replay needs a block number, for example: dryfork replay 9780113`);
  const netuid = listed2 || past ? 0 : wholeNumber("netuid", values.netuid);
  const limit = lossLimit(values["fail-if-loss"]);
  const change2 = command2 === "what-if" ? parseChange(changeText(values)) : void 0;
  const build = command2 === "upgrade" && values.wasm !== void 0 ? localBuild(values.wasm) : void 0;
  if (build && (values.from !== void 0 || values.to !== void 0))
    throw new Usage("--wasm takes the place of --from and --to: the control runs the block's own runtime");
  if (values["no-migrations"] && !build) throw new Usage("--no-migrations needs --wasm");
  const versions = command2 === "upgrade" && !build ? [values.from, values.to].map(release) : [];
  const block = command2 === "prove" && !listed2 || values.block !== void 0 ? wholeNumber("block", values.block) : void 0;
  if (values.mode !== void 0 && values.mode !== "tempo" && values.mode !== "rewind")
    throw new Usage(`--mode is rewind or tempo, not "${values.mode}"`);
  const tempo = values.mode === "tempo";
  if (values.blocks !== void 0 && !tempo) throw new Usage("--blocks needs --mode tempo");
  if (tempo && (values.offline || values.snapshot))
    throw new Usage("--mode tempo reads what other subnets need too: no snapshot holds that");
  const blocks = values.blocks === void 0 ? void 0 : wholeNumber("blocks", values.blocks);
  const canUseSnapshot = command2 === "what-if" || command2 === "up" || command2 === "prove" && !listed2;
  if (!canUseSnapshot && (values.offline || values.snapshot && command2 !== "snapshot"))
    throw new Usage(
      `${command2}${listed2 ? " with --row or --set" : ""} reads from the node: it has no --offline or --snapshot`
    );
  const say = (text2) => console.error(`  ${text2}`);
  const shipped = fileURLToPath2(new URL(`snapshots/${netuid}/`, PACKAGE));
  const pulling = command2 === "snapshot" && second === "pull";
  const building = command2 === "snapshot" && second === "build";
  const folder2 = values.snapshot ?? (building || !pulling && existsSync5(shipped) ? shipped : pulledTo(netuid));
  if (canUseSnapshot && values.offline && !values.snapshot && !existsSync5(folder2))
    throw new Usage(
      servedAt(netuid) ? `the state of subnet ${netuid} is not on this machine yet. Get it once, then run this again: dryfork snapshot pull --netuid ${netuid}` : `there is no saved state of subnet ${netuid}. Run it without --offline, or save one: dryfork snapshot build --netuid ${netuid}`
    );
  const kept = canUseSnapshot && (values.offline || values.snapshot) ? await readSnapshot(folder2) : void 0;
  if (kept && (kept.manifest.netuid !== netuid || (block ?? kept.manifest.block) !== kept.manifest.block))
    throw new Usage(`this snapshot holds ${describeSnapshot(kept.manifest)}`);
  if (kept) say(`snapshot: ${describeSnapshot(kept.manifest)}${values.offline ? "; network off" : ""}`);
  const node = new Guard({
    ...values.endpoint && { endpoint: values.endpoint },
    onWait: (s, why) => say(`waiting ${s} s: ${why}`)
  });
  const guard = kept ? new Guard({ upstream: kept.snapshot.over(values.offline ? void 0 : node) }) : node;
  const cache = values["no-cache"] || kept ? void 0 : new DiskCache();
  const reading = { guard, ...cache && { cache }, onStep: say };
  const shared2 = { netuid, ...reading };
  try {
    if (past) {
      const replay = await replayBlock({ ...reading, block: past });
      console.log(values.json ? JSON.stringify(replay, null, 2) : describeReplay(replay));
      return 0;
    }
    if (command2 === "snapshot")
      return await snapshotCommand(second, {
        folder: folder2,
        from: values.from,
        block,
        localNode: values["local-node"],
        ...shared2
      });
    if (command2 === "up" && values["wallet-home"] !== void 0) await writeDevWallet(values["wallet-home"]);
    if (command2 === "up")
      return await up({
        ...shared2,
        at: values.at,
        port,
        origins: values["allow-origin"],
        ...kept && values.offline && { keptEpoch: kept.manifest.block }
      });
    if (change2) {
      const at2 = kept?.manifest.block ?? block;
      const question = { ...shared2, change: change2, ...at2 !== void 0 && { block: at2 } };
      if (tempo) {
        const report2 = await whatIfTempo({ ...question, ...blocks !== void 0 && { blocks } });
        await keepHtml(values.html, report2);
        console.log(values.json ? JSON.stringify(report2, null, 2) : describeReport(report2));
        return reportCode(report2, limit);
      }
      const report = await whatIf({
        ...question,
        ...kept && values.offline && {
          asOf: `As of ${kept.manifest.builtAt.slice(0, 10)}, when the snapshot was made (run it without --offline to ask again):`
        }
      });
      await keepHtml(values.html, report);
      console.log(values.json ? JSON.stringify(report, null, 2) : describeReport(report));
      return reportCode(report, limit);
    }
    if (command2 === "upgrade") {
      const reports = await upgrade({
        ...shared2,
        ...build ? { wasm: build, noMigrations: values["no-migrations"] === true } : { from: versions[0], to: versions[1] },
        ...cache && { codes: cache.codes }
      });
      for (const r of reports)
        if (!isPassedOver(r))
          await keepHtml(
            reports.length > 1 ? values.html?.replace(/(\.html)?$/, `-${r.runtime.spec}.html`) : values.html,
            r
          );
      if (values.json) console.log(JSON.stringify(reports, null, 2));
      else console.log(reports.map(describePair).join("\n\n"));
      const codes = reports.map((r) => isPassedOver(r) ? 0 : reportCode(r, limit));
      return codes.includes(4) ? 4 : codes.includes(7) ? 7 : 0;
    }
    if (listed2) {
      const done = values.out ? finished(values.out) : /* @__PURE__ */ new Map();
      const { version } = JSON.parse(readFileSync4(PACKAGE, "utf8"));
      for (const row of rows.filter((r) => !done.has(r.id))) {
        const line = await runRow(row, { ...reading, version: process.env.DRYFORK_COMMIT ?? version });
        if (values.out) append(values.out, line);
        console.log(values.json ? JSON.stringify(line) : describeLine(line));
        done.set(line.row, line);
      }
      const all = rows.map((r) => done.get(r.id));
      const bad2 = all.filter((l) => !isEqual(l));
      if (rows.length > 1)
        console.error(
          `${all.length} rows: ${all.length - bad2.length} equal to mainnet${bad2.length ? `; not equal or could not run: ${bad2.map((l) => l.row).join(", ")}` : ""}`
        );
      return bad2.length ? 4 : 0;
    }
    const proof = await proveEpoch({ ...shared2, block });
    console.log(values.json ? JSON.stringify(proof, null, 2) : describeProof(proof));
    return proof.verdict === "different" ? 4 : 0;
  } finally {
    await guard.close();
    await node.close();
  }
}
var HELP, PACKAGE, keepHtml, wholeNumber, exitCode, CHANGES, READ, OPTIONS, changeText, lossLimit, reportCode, localBuild, release, describePair, PUT_OFF2;
var init_main = __esm({
  "cli/src/main.ts"() {
    "use strict";
    init_src();
    init_cache();
    init_dev_wallet();
    init_doctor();
    init_html();
    init_local_node();
    init_proof_list();
    init_run();
    init_snapshots();
    HELP = `dryfork: fork Bittensor with a subnet's real state, change one thing, run the epoch, and read who gains and who loses.

Usage
  dryfork what-if --netuid <n> <change>    run the subnet's last epoch with and without one change
  dryfork upgrade --netuid <n> --from <v> --to <v>
                                           run the last epoch before the newer release under both
  dryfork upgrade --netuid <n> --wasm <file> [--no-migrations]
                                           the same against a runtime you built yourself
  dryfork prove --netuid <n> --block <e>   run a past epoch on a fork and compare it with mainnet, byte for byte
  dryfork prove --row <id>                 repeat one row of the published proof list (C1 to C18, M1 to M6, 1 to 117)
  dryfork prove --set <C|M|R|H|J>          repeat a whole group of it
  dryfork replay <block>                   build a past block again with its own transactions and compare all it wrote

  dryfork up --netuid <n>                  start a local node on a fork, for btcli and the SDK
  dryfork run -- <command>                 run btcli, a script or any program on it; it can reach this fork only
  dryfork as <who> -- <pallet.call> <args> one call on it as any key: owner, uid:12, coldkey:12 or an address
  dryfork delegate <owner|validator|uid:n> let the public test wallet act for the owner, or set a validator's weights
  dryfork jump                             build blocks on the local node until the subnet's next epoch has run
  dryfork doctor                           check the Node version, free disk and what the public node says

  dryfork snapshot build --netuid <n>      keep everything an epoch reads in one file, and check it with the network off
  dryfork snapshot verify --netuid <n>     read part of a snapshot again from a public node
  dryfork snapshot pull --netuid <n>       fetch the page's state of one of ${SERVED_SUBNETS.length} subnets (or --from <url>), for --offline

Changes (one at a time)
  --set <name>=<value>       a setting that acts in the epoch: ${SETTINGS.map((s) => s.name).join(", ")}
  --split <part>=<percent>   ${SPLIT_PARTS.join(", ")}; exactly one part is "rest": --split miner=33,validator=rest
  --silence <slot>           a validator stops setting weights
  --stake <slot>=<+/-TAO>    stake added to or taken from a slot: --stake 12=+100
  --weights <file>           weights of one or more validators, as JSON

Options
  --block <e>           block of a past epoch (what-if: default is the newest finished one)
  --mode tempo          what-if: build new blocks after that epoch and run the next one, instead of that epoch again
  --blocks <k>          with --mode tempo: how many (default 36, about 20 s each the first time; a whole tempo at most)
  --fail-if-loss <p>%   exit 7 when a slot loses more than this
  --json                what-if, upgrade, prove, as, delegate, jump, doctor: print the result as JSON
  --html <file>         what-if, upgrade: also write the report as one HTML file that needs no network
  --out <file>          prove --row, --set: add each row to this file, and pass over rows that have a result in it
  --offline             what-if, prove, up: use the snapshot that came with dryfork, and no network
                        (up then forks just before its epoch and holds what the first 4 blocks read)
  --snapshot <folder>   the same with another snapshot; without --offline, what it lacks is read from the node
  --local-node          snapshot build: also keep what a local node reads in its first blocks
  --at <block>          up: fork after this block, latest, or last-epoch (the epoch is then the first new block)
  --port <n>            up, run, as, delegate: port of the local node (up: any free one)
  --no-fence            run: hold only Python to the fork, for a program that also needs another address
  --allow-origin <url>  up: let web pages of this address connect
  --wallet-home <dir>   up: also write the public test wallet "alice" under this folder, for a script of yours
  --endpoint <url>      archive node to read from (default ${ARCHIVE})
  --no-cache            read everything from the chain again
  -h, --help            show this text
  -v, --version         show the version

dryfork only reads from the real chain. It never signs or sends anything to it.

Exit codes: 0 done, or equal \xB7 1 unexpected error \xB7 2 wrong arguments \xB7 3 node unavailable \xB7 4 differs from mainnet
            5 refused for safety \xB7 6 wrong checksum, a read the snapshot lacks, or a runtime we cannot read
            7 a loss above --fail-if-loss \xB7 8 nothing to measure \xB7 9 the chain refused the change
            prove --set: also 4 when a row could not run \xB7 run: the program's own code, or 5 when the guard refused it
`;
    PACKAGE = ["../package.json", "../../package.json"].map((p) => new URL(p, import.meta.url)).filter((u) => existsSync5(u) && JSON.parse(readFileSync4(u, "utf8")).name === "dryfork")[0];
    keepHtml = async (file, report) => {
      if (!file) return;
      await writeHtml(file, report, new URL("web/public/fonts/", PACKAGE));
      console.error(`  wrote ${file}`);
    };
    wholeNumber = (name2, text2) => {
      if (!text2 || !/^\d+$/.test(text2)) throw new Usage(`--${name2} needs a whole number`);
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
    READ = ["netuid", "endpoint", "no-cache", "json"];
    OPTIONS = {
      "what-if": [...READ, ...CHANGES, "block", "mode", "blocks", "fail-if-loss", "offline", "snapshot", "html"],
      upgrade: [...READ, "from", "to", "wasm", "no-migrations", "fail-if-loss", "offline", "snapshot", "html"],
      prove: [...READ, "block", "row", "set", "out", "offline", "snapshot"],
      up: [
        ...READ.filter((o) => o !== "json"),
        "at",
        "port",
        "allow-origin",
        "offline",
        "snapshot",
        "wallet-home"
      ],
      snapshot: [...READ.filter((o) => o !== "json"), "block", "from", "snapshot", "local-node", "offline"],
      replay: READ.filter((o) => o !== "netuid"),
      run: ["port", "no-fence"],
      as: ["port", "json"],
      delegate: ["port", "json"],
      jump: ["port", "json"],
      doctor: ["endpoint", "json"]
    };
    changeText = (values) => {
      const given = CHANGES.filter((k) => values[k] !== void 0);
      if (given.length !== 1 || values[given[0]].length !== 1)
        throw new Usage(`what-if needs exactly one change: ${CHANGES.map((c) => `--${c}`).join(", ")}`);
      const kind = given[0];
      const [text2] = values[kind];
      if (kind !== "weights") return `--${kind} ${text2}`;
      if (!existsSync5(text2)) throw new Usage(`--weights: there is no file ${text2}`);
      return `--weights ${readFileSync4(text2, "utf8")}`;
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
    localBuild = (file) => {
      if (!existsSync5(file)) throw new Usage(`--wasm: there is no file ${file}`);
      const code2 = new Uint8Array(readFileSync4(file));
      const magic = Buffer.from(code2.subarray(0, 8)).toString("hex");
      if (!magic.startsWith("0061736d") && !magic.startsWith("52bc537646db8e05"))
        throw new Usage(`--wasm: ${file} is not a runtime: neither WebAssembly nor a compressed one`);
      return { code: code2, name: basename2(file) };
    };
    release = (text2, i) => {
      if (text2 === void 0)
        throw new Usage(`upgrade needs --${i ? "to" : "from"}, for example --from v600 --to v601`);
      return parseVersion(text2);
    };
    describePair = (r) => isPassedOver(r) ? `Runtime v${r.from} -> v${r.to}: passed over, ${r.skipped}` : describeReport(r);
    PUT_OFF2 = 10;
  }
});

// cli/src/leave.ts
var leave = (code2) => {
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code2)));
};

// cli/src/bin.ts
process.env.LOG_LEVEL ??= "error";
var { exitCode: exitCode2, main: main2 } = await Promise.resolve().then(() => (init_main(), main_exports));
var run = "npx github:edycutjong/dryfork";
var NEXT = {
  1: "run it again with DEBUG=1 and keep what it prints.",
  2: `${run} --help`,
  3: `try again in a few minutes. "${run} doctor" shows whether the public node is throttling you, and what-if --offline answers from a snapshot.`,
  5: 'use the test wallet "alice" and the address this fork printed; no real key belongs here.',
  6: `run it without --offline, or make the snapshot again: ${run} snapshot build --netuid <n>`,
  8: `choose a change that acts in an epoch, for example: ${run} what-if --netuid <n> --split miner=33,validator=rest`,
  9: "nothing was sent anywhere. Change what the chain named above and run it again."
};
var code;
try {
  code = await main2(process.argv.slice(2));
} catch (e) {
  code = exitCode2(e);
  console.error(`dryfork: ${e.message}`);
  if (NEXT[code]) console.error(`Next: ${NEXT[code]}`);
  if (process.env.DEBUG) console.error(e.stack);
}
leave(code);
/*! Bundled license information:

@noble/hashes/esm/utils.js:
  (*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/
