// The tests P1 to P20 of spec/client/client.md, with an engine that is a real program.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { EngineError, type Exit, type Progress, type Session, SessionError } from "ugi-client";
import { type StartOptions, start } from "ugi-client/node";
import { until, within } from "./time.js";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENGINE = fileURLToPath(new URL("engine.js", import.meta.url));
const LIMITS = { timeout: 10_000 };

const rules = { format: "advanced", ruleset: "ligungi-0.26" } as const;
const position = { moves: [] };
const params = { rules, position, limits: { timeMs: 1000 } };

const sessions: Session[] = [];

async function startEngine(
  behaviour: string,
  args: string[] = [],
  options?: StartOptions,
): Promise<Session> {
  const command = [ENGINE, behaviour, ...args];
  const session = await start(process.execPath, command, { timeoutMs: 8000, ...options });
  sessions.push(session);
  return session;
}

// So that a test that fails leaves no engine behind either.
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => within(5000, "close()", session.close())));
});

function pidOf(session: Session): number {
  return Number(session.info.engine.version);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function failsAs(reason: string, exit: Exit = null): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof SessionError, String(error));
    assert.deepEqual([error.reason, error.exitCode ?? error.signal], [reason, exit]);
    return true;
  };
}

async function numbersOf(progress: AsyncIterable<Progress>): Promise<unknown[]> {
  const nodes: unknown[] = [];
  for await (const { stats } of progress) nodes.push(stats?.nodes);
  return nodes;
}

test("P1: an engine that behaves well", LIMITS, async () => {
  const session = await startEngine("good");
  const pid = pidOf(session);
  const first = session.search(params);
  assert.deepEqual(await numbersOf(first.progress), [1, 2, 3]);
  assert.equal((await first.result).move, "M*e1");

  const second = session.search({ rules, position, limits: { infinite: true } });
  assert.deepEqual(await second.stop(), { stopped: true });
  assert.equal((await second.result).move, "M*e1");

  assert.equal(await session.close(), 0);
  assert.equal(isRunning(pid), false);
  assert.equal(await session.close(), 0);
});

test("P2: 10 MiB on standard error", LIMITS, async () => {
  let length = 0;
  let strange = 0;
  const onStderr = (text: string): void => {
    length += text.length;
    strange += text.replace(/[é\n]/g, "").length;
  };
  const session = await startEngine("noisy", [], { onStderr });
  await session.ping();
  await session.close();
  assert.deepEqual([length, strange], [5 * 1024 * 1024 + 1, 0]);

  const unheard = await startEngine("noisy");
  await unheard.ping();
  await unheard.close();
});

test("P3: 20,000 messages of progress that nobody takes", LIMITS, async () => {
  const session = await startEngine("flood");
  const { result } = session.search(params);
  assert.equal((await result).move, "M*e1");
  await session.close();
});

test("P4: an engine that reads nothing for a while, and writes a lot", LIMITS, async () => {
  const session = await startEngine("slow-reader");
  await session.setOptions({ book: "a".repeat(900 * 1024) });
  await session.close();
});

test("P5: an engine that ends in the middle of a search", LIMITS, async () => {
  const session = await startEngine("dies");
  await assert.rejects(session.search(params).result, failsAs("ended", 3));
  await assert.rejects(session.ping(), failsAs("ended", 3));
  assert.equal(await session.close(), 3);
});

test("P6: an engine that does not end when it should", LIMITS, async () => {
  const session = await startEngine("stubborn");
  await session.ping();
  assert.equal(await within(5000, "close()", session.close()), null);
  assert.equal(isRunning(pidOf(session)), false);
});

test("P6: the same after nonsense", LIMITS, async () => {
  const session = await startEngine("nonsense");
  await assert.rejects(session.search(params).result, failsAs("broken"));
  assert.equal(await within(5000, "close()", session.close()), null);
  assert.equal(isRunning(pidOf(session)), false);
});

test("P7: arguments arrive as they are", LIMITS, async () => {
  const args = ["a b", '"', "*", "$HOME", "", "\\", 'a\\"b\\', "%PATH%", "é"];
  const session = await startEngine("arguments", args);
  assert.deepEqual(JSON.parse(session.info.engine.author ?? ""), args);
  await session.close();
});

test("P8: a program that does not exist", LIMITS, async () => {
  await assert.rejects(start("/does/not/exist"), /\/does\/not\/exist/);
  await assert.rejects(start("does-not-exist", ["a"]), /does-not-exist/);
});

test("P9: many requests at the same time", LIMITS, async () => {
  const session = await startEngine("good");
  const task = async (): Promise<void> => {
    for (let count = 0; count < 100; count++) await session.ping();
  };
  await Promise.all(Array.from({ length: 8 }, task));
  await session.close();
});

test("P10: an engine that ends right after the result", LIMITS, async () => {
  const session = await startEngine("last-words");
  assert.equal((await session.search(params).result).move, "M*e1");
  const pings = async (): Promise<void> => {
    for (;;) await session.ping();
  };
  await assert.rejects(pings(), failsAs("ended", 0));
});

test("an engine whose last words come when it has ended already", LIMITS, async () => {
  const session = await startEngine("heir");
  assert.equal((await session.search(params).result).move, "M*e1");
  assert.equal(await session.close(), 0);
});

test("P11: an engine that reads nothing at all", LIMITS, async () => {
  const session = await startEngine("deaf");
  const requests = Array.from({ length: 200 }, () =>
    session.setOptions({ book: "a".repeat(10 * 1024) }),
  );
  const failures = Promise.all(requests.map((request) => assert.rejects(request, failsAs("closed"))));
  await within(5000, "close()", session.close());
  await failures;
  assert.equal(isRunning(pidOf(session)), false);
});

test("P12: two engines at once", LIMITS, async () => {
  const [first, second] = await Promise.all([startEngine("good"), startEngine("good")]);
  assert.equal(await first.close(), 0);
  await second.ping();
  assert.equal((await second.search(params).result).move, "M*e1");
  assert.equal(await second.close(), 0);
});

test("P13: an engine that has ended, unnoticed so far", LIMITS, async () => {
  const session = await startEngine("short-lived");
  // Nothing else happens in this program meanwhile, so it cannot notice.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  await assert.rejects(session.setOptions({ book: "a".repeat(100_000) }), failsAs("ended", 0));
  await assert.rejects(session.ping(), failsAs("ended", 0));
});

test("P14: an engine that ends with its input, but not on `quit`", LIMITS, async () => {
  const session = await startEngine("ignores-quit");
  await session.ping();
  assert.equal(await session.close(), 0);
});

test("P15: a session that the program has forgotten", LIMITS, async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const pid = await start(process.execPath, [ENGINE, "good"]).then(pidOf);
  await until(9000, "the end of the engine", () => {
    collect();
    return !isRunning(pid);
  });
});

/** Starts 200 searches, each with a message of more than 10 KiB. All have to fail as closed. */
function searchMuch(session: Session): Promise<unknown> {
  const game = "a".repeat(10 * 1024);
  const searches = Array.from({ length: 200 }, (_, at) =>
    session.search({ ...params, game, seed: at + 1 }),
  );
  return Promise.all(searches.map((search) => assert.rejects(search.result, failsAs("closed"))));
}

test("P16: `quit` overtakes nothing that waits to be written", LIMITS, async () => {
  const session = await startEngine("late-reader");
  const failures = searchMuch(session);
  assert.equal(await session.close(), 0);
  await failures;
});

test("P17: an engine that never reads again", LIMITS, async () => {
  const session = await startEngine("deaf");
  const failures = searchMuch(session);
  const begin = performance.now();
  assert.equal(await session.close(), null);
  const time = performance.now() - begin;
  assert.ok(time >= 1900 && time <= 5000, `after ${time} ms`);
  assert.equal(isRunning(pidOf(session)), false);
  await failures;
});

/** Starts an engine whose child holds its pipes, and ends that child in the end. */
async function withParent(body: (session: Session) => Promise<void>): Promise<void> {
  const session = await startEngine("parent");
  const child = Number(session.info.engine.author);
  try {
    await body(session);
  } finally {
    if (isRunning(child)) process.kill(child);
  }
}

test("P18: an engine that crashes while its child holds its pipes", LIMITS, () =>
  withParent(async (session) => {
    const begin = performance.now();
    const search = session.search(params);
    await assert.rejects(search.result, failsAs("ended", 3));
    const time = performance.now() - begin;
    assert.ok(time < 2000, `after ${time} ms`);
    assert.deepEqual(await numbersOf(search.progress), [1]);
  }),
);

test("closing an engine whose child holds its pipes", LIMITS, () =>
  withParent(async (session) => {
    assert.equal(await within(5000, "close()", session.close()), 0);
  }),
);

const POSIX = { ...LIMITS, skip: process.platform === "win32" && "Windows has no such thing" };

test("P19: an engine that a signal ends", POSIX, async () => {
  const session = await startEngine("suicidal");
  await assert.rejects(session.search(params).result, failsAs("ended", "SIGKILL"));
  assert.equal(await session.close(), "SIGKILL");
});

test("an engine that closes only its output, and has to be killed", POSIX, async () => {
  const session = await startEngine("mute");
  await assert.rejects(session.search(params).result, failsAs("ended", null));
  assert.equal(await session.close(), null);
  assert.equal(isRunning(pidOf(session)), false);
});

const infinite = { rules, position, limits: { infinite: true } };

function isBusy(error: unknown): boolean {
  return error instanceof EngineError && error.kind === "busy";
}

test("P20: a search that the program lets go of", LIMITS, async () => {
  const session = await startEngine("good");
  const first = (progress: AsyncIterable<Progress>): Promise<unknown> =>
    progress[Symbol.asyncIterator]().next();

  await session.search(infinite).use(({ progress }) => first(progress));
  assert.equal((await session.search(params).result).move, "M*e1");

  const own = new RangeError("the program's own");
  const failing = session.search(infinite).use(async ({ progress }) => {
    await first(progress);
    throw own;
  });
  await assert.rejects(failing, own);
  assert.equal((await session.search(params).result).move, "M*e1");

  {
    await using search = session.search(infinite);
    await first(search.progress);
  }
  assert.equal((await session.search(params).result).move, "M*e1");

  await first(session.search(infinite).progress);
  await assert.rejects(session.search(params).result, isBusy);
});

test("a function for standard error that throws", LIMITS, async () => {
  // The error is an uncaught exception. A program that notes these and goes on loses nothing.
  const program = `
    import { start } from "ugi-client/node";
    let errors = 0;
    let length = 0;
    process.on("uncaughtException", (error) => { errors += error.message === "own"; });
    const onStderr = (text) => { length += text.length; throw new Error("own"); };
    const args = [${JSON.stringify(ENGINE)}, "noisy"];
    const session = await start(process.execPath, args, { onStderr, timeoutMs: 8000 });
    await session.ping();
    const code = await session.close();
    console.log(JSON.stringify([code, length, errors > 0]));`;
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", program], {
    cwd: ROOT,
    timeout: 9000,
  });
  assert.deepEqual(JSON.parse(stdout), [0, 5 * 1024 * 1024 + 1, true]);
});

const WINDOWS = { ...LIMITS, skip: process.platform !== "win32" && "only Windows has batch files" };

test("batch files are refused, because a shell would run them", WINDOWS, async () => {
  for (const name of ["engine.bat", "engine.CMD", "engine.bat.", "engine.cmd "]) {
    await assert.rejects(start(name), { code: "EINVAL" }, name);
  }
});

test("a time limit on the start of an engine that is no engine", LIMITS, async () => {
  const pids: number[] = [];
  const started = start(
    process.execPath,
    ["-e", "console.error(process.pid); setInterval(() => {}, 1000)"],
    { timeoutMs: 1000, onStderr: (text) => pids.push(Number(text)) },
  );
  await assert.rejects(started, failsAs("timeout"));
  await until(5000, "the end of the engine", () => !pids.some(isRunning));
});

test("the folder and the environment of an engine", LIMITS, async () => {
  const code = "console.error(JSON.stringify([process.cwd(), process.env.UGI_TEST]))";
  const cwd = realpathSync(tmpdir());
  let written = "";
  const started = start(process.execPath, ["-e", code], {
    cwd,
    env: { ...process.env, UGI_TEST: "yes" },
    onStderr: (text) => {
      written += text;
    },
  });
  await assert.rejects(started, failsAs("ended", 0));
  assert.deepEqual(JSON.parse(written), [cwd, "yes"]);
});
