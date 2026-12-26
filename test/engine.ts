// A small engine for the tests, started as a real program. It knows no rules: it plays the same move always.
// Its first argument says how it behaves, or misbehaves; the others are for "arguments". It tells its process
// id in the place of its version.
import { spawn } from "node:child_process";
import { closeSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";

interface Request {
  readonly id?: number;
  readonly method: string;
  readonly params?: {
    readonly discard?: boolean;
    readonly seed?: number;
    readonly limits?: { readonly infinite?: true };
    readonly search?: number;
  };
}

const [behaviour = "good", ...rest] = process.argv.slice(2);
const KIB = 1024;
const RESULT = { move: "M*e1", lines: [{ moves: ["M*e1"], score: { cp: 0 } }], stats: { nodes: 3 } };
const NOISE = { jsonrpc: "2.0", method: "x-noise", params: { noise: "a".repeat(64 * KIB) } };

const late: Request[] = [];
let endless: number | undefined;
let author = "chessai";

function write(message: object, written?: () => void): void {
  process.stdout.write(`${JSON.stringify(message)}\n`, written);
}

function answer(id: number | undefined, result: object, written?: () => void): void {
  write({ jsonrpc: "2.0", id, result }, written);
}

function fail(id: number | undefined, code: number, kind: string): void {
  write({ jsonrpc: "2.0", id, error: { code, message: kind, data: { kind } } });
}

function progress(search: number | undefined, nodes: number): void {
  write({ jsonrpc: "2.0", method: "progress", params: { search, stats: { nodes } } });
}

function initialize(id: number | undefined): void {
  answer(id, {
    version: "0.1",
    engine: { name: "Test engine", version: String(process.pid), author },
    rules: [{ format: "advanced", ruleset: "ligungi-0.26" }],
    limits: ["timeMs"],
    features: [],
    options: [{ name: "book", type: "string", default: "" }],
  });
  if (behaviour === "nonsense") process.stdout.write("Hello, human!\n");
  if (behaviour === "short-lived") process.exit(0);
  if (behaviour === "deaf") input.pause();
  if (behaviour === "late-reader") {
    input.pause();
    setTimeout(() => input.resume(), 300);
  }
  if (behaviour === "slow-reader") {
    input.pause();
    for (let count = 0; count < 16; count++) write(NOISE);
    setTimeout(() => input.resume(), 300);
  }
}

function search({ id, params }: Request): void {
  if (endless !== undefined) {
    fail(id, 7, "busy");
    return;
  }
  if (behaviour === "dies" || behaviour === "parent") {
    progress(id, 1);
    process.stdout.write("", () => process.exit(3));
    return;
  }
  if (behaviour === "suicidal") {
    process.kill(process.pid, "SIGKILL");
    return;
  }
  if (behaviour === "mute") {
    closeSync(1);
    return;
  }
  if (behaviour === "last-words") {
    answer(id, RESULT, () => process.exit(0));
    return;
  }
  if (behaviour === "heir") {
    leaveAnswer({ jsonrpc: "2.0", id, result: RESULT });
    return;
  }
  const count = behaviour === "flood" ? 20_000 : 3;
  for (let nodes = 1; nodes <= count; nodes++) progress(id, nodes);
  if (params?.limits?.infinite) endless = id;
  else answer(id, RESULT);
}

/** Ends, and leaves it to another program to write the answer to the same output afterwards. */
function leaveAnswer(message: object): void {
  const code = 'process.on("disconnect", () => console.log(process.argv[1])); process.send("ready")';
  const heir = spawn(process.execPath, ["-e", code, JSON.stringify(message)], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    detached: true, // Or else Node ends it together with this program on Windows.
    windowsHide: true,
  });
  heir.once("message", () => process.exit(0));
}

function stop({ id, params }: Request): void {
  const stopped = endless !== undefined && endless === params?.search;
  if (stopped) {
    if (params?.discard) fail(endless, 8, "cancelled");
    else answer(endless, RESULT);
    endless = undefined;
  }
  answer(id, { stopped });
}

function take(request: Request): void {
  const { id, method } = request;
  if (method === "initialize") initialize(id);
  else if (behaviour === "late-reader") late.push(request);
  else if (method === "search") search(request);
  else if (method === "stop") stop(request);
  else if (method === "quit") quit();
  else answer(id, {});
}

function quit(): void {
  if (behaviour !== "ignores-quit") end();
}

/** Was that 200 searches in their order, then `quit`, and nothing else? */
function isAll(requests: Request[]): boolean {
  const last = requests.pop();
  const inOrder = requests.every(
    ({ method, params }, at) => method === "search" && params?.seed === at + 1,
  );
  return requests.length === 200 && inOrder && last?.method === "quit";
}

function end(): void {
  if (behaviour === "late-reader") process.exit(isAll(late) ? 0 : 1);
  if (!["stubborn", "nonsense", "deaf", "mute"].includes(behaviour)) process.exit(0);
}

// Whatever happens, no engine is left behind by the tests for long.
setTimeout(() => process.exit(9), 60_000);

if (behaviour === "arguments") author = JSON.stringify(rest);
if (behaviour === "parent") {
  // A program that holds the pipes of the engine open after its end.
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
    stdio: "inherit",
    detached: true,
    windowsHide: true,
  });
  child.unref();
  author = String(child.pid);
}
if (behaviour === "noisy") {
  await new Promise((resolve) => process.stderr.write(`${"é".repeat(5 * KIB * KIB)}\n`, resolve));
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => take(JSON.parse(line) as Request));
input.on("close", end);
