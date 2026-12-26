// What the scenarios leave open.
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import process from "node:process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  connect,
  connectWebSocket,
  connectWorker,
  type Limits,
  type Progress,
  type Search,
  type Session,
  SessionError,
} from "ugi-client";
import { FakeSocket, INFO, PortEngine, SocketEngine, StreamEngine } from "./engines.js";
import { until, within } from "./time.js";

const rules = { format: "advanced", ruleset: "ligungi-0.26" } as const;
const position = { moves: [] };
const params = { rules, position, limits: { timeMs: 1000 } };

function failsAs(reason: string): (error: unknown) => boolean {
  return (error) => error instanceof SessionError && error.reason === reason;
}

/** Starts a search and lets the engine send so much progress for it. */
async function searchWithProgress(count: number): Promise<{ search: Search; finish: () => void }> {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const search = session.search(params);
  const { id } = await engine.read();
  for (let nodes = 1; nodes <= count; nodes++) {
    engine.write({ jsonrpc: "2.0", method: "progress", params: { search: id, stats: { nodes } } });
  }
  return { search, finish: () => engine.write({ jsonrpc: "2.0", id, result: { move: "done" } }) };
}

async function takeAll(progress: AsyncIterable<Progress>): Promise<number[]> {
  const nodes: number[] = [];
  for await (const { stats } of progress) nodes.push(stats?.nodes ?? 0);
  return nodes;
}

function timers(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;
}

const MIB = 1024 * 1024;

const collect = ((): (() => void) => {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc") as () => void;
})();

function heapUsed(): number {
  collect();
  return process.memoryUsage().heapUsed;
}

/** So many lists in each other. */
function nested(levels: number): unknown {
  return JSON.parse("[".repeat(levels) + "]".repeat(levels));
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

test("no progress is left out while fewer than 64 wait", async () => {
  const { search, finish } = await searchWithProgress(64);
  finish();
  await search.result;
  assert.deepEqual(await takeAll(search.progress), range(1, 64));
});

test("of a flood that nobody takes, the newest are kept, and no more than 1,000", async () => {
  const { search, finish } = await searchWithProgress(5000);
  finish();
  await search.result;
  const nodes = await takeAll(search.progress);
  assert.ok(nodes.length >= 64 && nodes.length <= 1000, `${nodes.length} are kept`);
  assert.deepEqual(nodes, range(5001 - nodes.length, 5000));
});

/** An engine that sends progress of 1 MiB for a search, nearly all of it in a field that nobody knows. */
async function searchWithJunk(count: number): Promise<{ search: Search; finish: () => void }> {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const search = session.search(params);
  const { id } = await engine.read();
  for (let nodes = 1; nodes <= count; nodes++) {
    const start = `{"jsonrpc":"2.0","method":"progress","params":{"search":${id},"stats":{"nodes":${nodes}}`;
    const room = MIB - start.length - ',"x-junk":[]}}'.length;
    const junk = "{},".repeat(room / 3).slice(0, -1);
    engine.writeText(`${`${start},"x-junk":[${junk}]}}`.padEnd(MIB)}\n`);
  }
  return { search, finish: () => engine.write({ jsonrpc: "2.0", id, result: { move: "done" } }) };
}

test("no more than 16 MiB of progress wait, and it takes no more room than that", async () => {
  const before = heapUsed();
  const { search, finish } = await searchWithJunk(40);
  finish();
  await search.result;
  const megabytes = (heapUsed() - before) / 1e6;
  assert.ok(megabytes < 60, `${megabytes} MB wait`);
  assert.deepEqual(await takeAll(search.progress), range(25, 40));
});

test("a program can leave the loop over progress and come back", async () => {
  const { search, finish } = await searchWithProgress(3);
  for await (const { stats } of search.progress) {
    assert.equal(stats?.nodes, 1);
    break;
  }
  finish();
  assert.deepEqual(await takeAll(search.progress), [2, 3]);
  assert.deepEqual(await takeAll(search.progress), []);
});

test("two loops share the progress, and both end", async () => {
  const { search, finish } = await searchWithProgress(0);
  const loops = Promise.all([takeAll(search.progress), takeAll(search.progress)]);
  await sleep(10);
  finish();
  assert.deepEqual(await within(5000, "the end of both", loops), [[], []]);
});

test("aborting a search stops it with discard, and what still comes for it is dropped", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const abort = new AbortController();
  const search = session.search(params, { signal: abort.signal });
  const { id } = await engine.read();
  abort.abort(new Error("enough"));
  await assert.rejects(search.result, { message: "enough" });
  assert.deepEqual(await takeAll(search.progress), []);

  const stop = await engine.read();
  assert.equal(stop.method, "stop");
  assert.deepEqual(stop.params, { search: id, discard: true });
  engine.write({ jsonrpc: "2.0", method: "progress", params: { search: id, stats: { nodes: 1 } } });
  engine.write({
    jsonrpc: "2.0",
    id,
    error: { code: 8, message: "cancelled", data: { kind: "cancelled" } },
  });
  engine.write({ jsonrpc: "2.0", id: stop.id, result: { stopped: true } });

  const pong = session.ping();
  engine.write({ jsonrpc: "2.0", id: (await engine.read()).id, result: {} });
  await pong;
  assert.deepEqual(await takeAll(search.progress), []);
});

test("a search is not sent if its signal is aborted already", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const search = session.search(params, { signal: AbortSignal.abort() });
  await assert.rejects(search.result, { name: "AbortError" });
  await sleep(50);
  assert.equal(engine.unread, 0);
});

/** Starts a search and reads its request. */
async function startSearch(): Promise<{ engine: StreamEngine; search: Search; id: unknown }> {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const search = session.search(params);
  const { id } = await engine.read();
  return { engine, search, id };
}

test("a search is stopped with discard when its block is left", async () => {
  const own = new Error("the program's own");
  const ways: ((search: Search) => Promise<unknown>)[] = [
    (search) => search.use(() => undefined),
    (search) =>
      assert.rejects(
        search.use(() => Promise.reject(own)),
        own,
      ),
    (search) => search[Symbol.asyncDispose](),
  ];
  for (const leave of ways) {
    const { engine, search, id } = await startSearch();
    await leave(search);
    const { method, params } = await engine.read();
    assert.deepEqual([method, params], ["stop", { search: id, discard: true }]);
    engine.end();
  }
});

test("a search that has ended is not stopped when its block is left", async () => {
  const { engine, search, id } = await startSearch();
  engine.write({ jsonrpc: "2.0", id, result: { move: "done" } });
  assert.deepEqual(await search.use(({ result }) => result), { move: "done" });
  await search[Symbol.asyncDispose]();
  await sleep(50);
  assert.equal(engine.unread, 0);
});

test("neither a signal nor a time limit has a hold on a search that has ended", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const abort = new AbortController();
  const before = timers();
  const search = session.search(params, { signal: abort.signal, timeoutMs: 60_000 });
  assert.equal(timers(), before + 1);
  engine.write({ jsonrpc: "2.0", id: (await engine.read()).id, result: { move: "done" } });
  await search.result;
  assert.equal(timers(), before);
  assert.equal(getEventListeners(abort.signal, "abort").length, 0);
  abort.abort();
  await sleep(50);
  assert.equal(engine.unread, 0);
});

test("a search that fails while nobody looks does not end the program", async () => {
  const unhandled: unknown[] = [];
  const note = (error: unknown): void => {
    unhandled.push(error);
  };
  process.on("unhandledRejection", note);
  const engine = new StreamEngine();
  const session = await engine.ready();
  session.search(params).stop();
  engine.end();
  await assert.rejects(session.ping(), failsAs("ended"));
  await sleep(50);
  process.off("unhandledRejection", note);
  assert.deepEqual(unhandled, []);
});

test("a very long time limit is no short one", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const pong = session.ping({ timeoutMs: Number.POSITIVE_INFINITY });
  const { id } = await engine.read();
  await sleep(50);
  engine.write({ jsonrpc: "2.0", id, result: {} });
  await pong;
});

test("params that the protocol does not allow are refused before they are sent", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const refused: [Limits, RegExp][] = [
    [{ timeMs: 12.5 }, /params\.limits\.timeMs is not an integer/],
    [{ timeMs: Number.NaN }, /params\.limits\.timeMs is not an integer/],
    [{ nodes: 2 ** 53 }, /params\.limits\.nodes is not an integer/],
    [{}, /params\.limits is empty/],
    [{ infinite: true, timeMs: 1 }, /params\.limits\.infinite/],
    [{ time: 5 } as Limits, /params\.limits\.time is not a field/],
  ];
  for (const [limits, message] of refused) {
    const { result } = session.search({ rules, position, limits });
    await assert.rejects(result, (error) => error instanceof TypeError && message.test(error.message));
  }
  await assert.rejects(session.setOptions({ threads: Number.NaN }), TypeError);
  await sleep(50);
  assert.equal(engine.unread, 0);
});

test("half of a surrogate pair is not sent, and neither are more than 100 levels", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const endless: { field?: unknown } = {};
  endless.field = endless;
  const refused = [
    session.setOptions({ name: "\ud83d" }),
    session.setOptions({ "\ude00": 1 }),
    session.legalMoves({ format: "advanced", ruleset: "\ude00\ud83d" }, position),
    session.search({ ...params, game: "a\ud800b" }).result,
    session.search({ ...params, "x-a": nested(99) } as typeof params).result,
    session.search({ ...params, "x-a": endless } as typeof params).result,
  ];
  for (const call of refused) await assert.rejects(call, TypeError);
  await sleep(50);
  assert.equal(engine.unread, 0);

  const allowed = { ...params, game: "\ud83d\ude00", "x-a": nested(98) };
  session.search(allowed);
  assert.deepEqual((await engine.read()).params, allowed);
});

test("half of a surrogate pair in a frame ends the session, and so do more than 100 levels", async () => {
  for (const value of ["\ud800", { "\udfff": 1 }, nested(99)]) {
    const engine = new SocketEngine();
    const session = await engine.ready();
    const pong = session.ping();
    engine.write({ jsonrpc: "2.0", method: "later", params: { "x-a": value } });
    await assert.rejects(pong, failsAs("broken"));
  }
});

test("a field that is undefined is left out", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const search = session.search({ ...params, game: undefined } as unknown as typeof params);
  assert.deepEqual((await engine.read()).params, params);
  search.stop({ discard: undefined });
  assert.deepEqual(Object.keys((await engine.read()).params as object), ["search"]);
});

test("the engine is told who asks", async () => {
  const engine = new StreamEngine();
  engine.connect({ client: { name: "Test", version: "1" } }).catch(() => undefined);
  assert.deepEqual((await engine.read()).params, {
    versions: ["0.1"],
    client: { name: "Test", version: "1" },
  });
  engine.end();
});

test("the error of a broken session quotes the start of what was read", async () => {
  for (const [text, quoted] of [
    ["thinking...\n", "thinking..."],
    [`${"a".repeat(2_000_000)}`, "aaaaaaaaaa"],
    ['{"jsonrpc":"2.0","id":"nobody","result":{}}\n', '"id":"nobody"'],
    ['{"jsonrpc":"2.0",  "id":1.0}\n', '"{"jsonrpc":"2.0",  "id":1.0}"'],
    ["ding\u0007\n", '"ding\\u{7}"'],
  ] as const) {
    const engine = new StreamEngine();
    const session = await engine.ready();
    engine.writeText(text);
    await until(5000, "the end", () => engine.unread > 0); // quit
    await assert.rejects(session.ping(), (error) => {
      assert.ok(failsAs("broken")(error));
      assert.ok(String(error).includes(quoted) && String(error).length < 400, String(error));
      return true;
    });
    engine.end();
  }
});

test("names that every object has are no kinds of errors and no types of options", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const pong = session.ping();
  const { id } = await engine.read();
  engine.write({ jsonrpc: "2.0", id, error: { code: 7, message: "", data: { kind: "toString" } } });
  await assert.rejects(pong, failsAs("broken"));

  const second = new StreamEngine();
  const opened = second.connect();
  const options = [{ name: "a", type: "constructor", default: 1 }];
  second.write({ jsonrpc: "2.0", id: (await second.read()).id, result: { ...INFO, options } });
  assert.deepEqual((await opened).info.options, options);
});

test("a stream that fails is an engine that has ended", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const pong = session.ping();
  engine.fail();
  await assert.rejects(within(5000, "the end", pong), failsAs("ended"));
});

test("an engine that takes nothing any more is given up", async () => {
  const { readable, writable } = new StreamEngine();
  const writer = writable.getWriter();
  const broken = new WritableStream<Uint8Array>({
    write: () => Promise.reject(new Error("nobody reads")),
  });
  writer.releaseLock();
  await assert.rejects(
    within(5000, "the end", connect({ readable, writable: broken })),
    failsAs("ended"),
  );
});

test("the engine's input is closed at once, and not when its time to end is over", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const before = timers();
  const closed = session.close();
  await engine.inputClosed;
  assert.equal(timers(), before + 1, "its time to end is not running");
  engine.end();
  await closed;
});

test("closing does not wait for ever for streams that stay open", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  assert.equal(await within(5000, "close()", session.close()), null);
});

test("`await using` closes the session", async () => {
  const engine = new StreamEngine();
  const session = await engine.ready();
  const closed = session[Symbol.asyncDispose]();
  assert.equal((await engine.read()).method, "quit");
  engine.end();
  await closed;
  await assert.rejects(session.ping(), failsAs("closed"));
});

test("a session that the program has forgotten is closed", async () => {
  const engine = new StreamEngine();

  // As long as somebody waits for an answer, the session is not forgotten.
  const result = await (async () => {
    const session = await engine.ready();
    return { of: session.search(params).result };
  })();
  const { id } = await engine.read();
  for (let round = 0; round < 10; round++) {
    collect();
    await sleep(5);
  }
  assert.equal(engine.unread, 0);
  engine.write({ jsonrpc: "2.0", id, result: { move: "done" } });
  assert.deepEqual(await result.of, { move: "done" });

  await until(10_000, "quit", () => {
    collect();
    return engine.unread > 0;
  });
  assert.equal((await engine.read()).method, "quit");
});

test("a socket may still be connecting", async () => {
  const sent: string[] = [];
  const socket = new FakeSocket(
    (text) => sent.push(text),
    () => undefined,
  );
  const opened = connectWebSocket(socket);
  await sleep(10);
  assert.deepEqual(sent, []);
  socket.open();
  await until(5000, "initialize", () => sent.length === 1);
  socket.deliver(JSON.stringify({ jsonrpc: "2.0", id: 1, result: INFO }));
  await (await opened).close();
});

test("a socket that cannot connect is an engine that has ended", async () => {
  const socket = new FakeSocket(
    () => undefined,
    () => undefined,
  );
  const opened = connectWebSocket(socket);
  socket.close();
  await assert.rejects(opened, failsAs("ended"));
});

test("a socket that is closed already is an engine that has ended", async () => {
  const socket = new FakeSocket(
    () => undefined,
    () => undefined,
  );
  socket.close();
  await sleep(10);
  await assert.rejects(within(5000, "the end", connectWebSocket(socket)), failsAs("ended"));
});

test("a frame that is no text ends the session", async () => {
  const engine = new SocketEngine();
  const session = await engine.ready();
  const pong = session.ping();
  engine.socket.deliver(new ArrayBuffer(8));
  await assert.rejects(pong, failsAs("broken"));
});

/** Only looks like a `Worker`, which Node does not have. */
class FakeWorker extends EventTarget {
  readonly received: { readonly id?: number; readonly method: string }[] = [];
  terminated = false;

  postMessage(message: unknown): void {
    this.received.push(structuredClone(message) as (typeof this.received)[number]);
  }

  terminate(): void {
    this.terminated = true;
  }
}

async function openWorker(): Promise<{ worker: FakeWorker; session: Session }> {
  const worker = new FakeWorker();
  const opened = connectWorker(worker);
  const answer = { jsonrpc: "2.0", id: worker.received[0]?.id, result: INFO, error: undefined };
  worker.dispatchEvent(new MessageEvent("message", { data: answer }));
  return { worker, session: await opened };
}

test("a worker gets objects, and is terminated in the end", async () => {
  const { worker, session } = await openWorker();
  const start = performance.now();
  const closed = session.close();
  assert.deepEqual(worker.received[1], { jsonrpc: "2.0", method: "quit" });
  assert.equal(worker.terminated, false);
  await within(5000, "close()", closed);
  assert.equal(worker.terminated, true);
  assert.ok(performance.now() - start > 1900, "it had less than two seconds to end");
});

test("closing a port gives the engine two seconds, unless it has closed the port itself", async () => {
  const engine = new PortEngine();
  const session = await engine.ready();
  const start = performance.now();
  await within(5000, "close()", session.close());
  assert.ok(performance.now() - start > 1900, "it had less than two seconds to end");

  const second = new PortEngine();
  const ended = await second.ready();
  const before = timers();
  second.end();
  await assert.rejects(ended.ping(), failsAs("ended"));
  assert.equal(timers(), before, "it waits for an engine that has ended");
  await ended.close();
});

test("a worker that fails has ended", async () => {
  const { worker, session } = await openWorker();
  const pong = session.ping();
  worker.dispatchEvent(Object.assign(new Event("error"), { message: "out of memory" }));
  await assert.rejects(pong, (error) => failsAs("ended")(error) && /out of memory/.test(String(error)));
});

test("a worker may be sent what JSON cannot hold, and may send it", async () => {
  const { worker, session } = await openWorker();
  const pong = session.ping();
  const loop: { loop?: unknown } = {};
  loop.loop = Object.assign(loop, { jsonrpc: "2.0", id: 10n });
  worker.dispatchEvent(new MessageEvent("message", { data: loop }));
  await assert.rejects(pong, failsAs("broken"));
});

test("the types of browsers fit", () => {
  const fits = (worker: Worker, port: MessagePort, socket: WebSocket) => [
    connectWorker(worker),
    connectWorker(port),
    connectWebSocket(socket),
  ];
  assert.ok(fits);
});
