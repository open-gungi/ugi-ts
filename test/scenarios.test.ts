// The conversations of spec/client/scenarios.json, with an engine that reads and writes what they say.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  EngineError,
  type Progress,
  type Search,
  type SearchParams,
  type Session,
  SessionError,
  type SetOptionsParams,
} from "ugi-client";
import type { LegalMovesParams } from "../dist/generated/types.js";
import { type Message, PortEngine, type ScriptedEngine, SocketEngine, StreamEngine } from "./engines.js";
import { readSpec } from "./schema.js";
import { until, within } from "./time.js";

type Fields = Record<string, unknown>;
type Text = string | { readonly $repeat: readonly [string, number] };

interface Step {
  readonly setup?: string;
  readonly call?: string;
  readonly as?: string;
  readonly args?: Fields;
  readonly timeoutMs?: number;
  readonly read?: { readonly method: string; readonly params?: Fields };
  readonly write?: Fields;
  readonly pieces?: number;
  readonly end?: string;
  readonly writeAll?: readonly Fields[];
  readonly writeText?: Text;
  readonly writeHex?: string;
  readonly writeLong?: number;
  readonly writeMany?: number;
  readonly of?: string;
  readonly result?: string;
  readonly error?: string;
  readonly fails?: string;
  readonly why?: string;
  readonly is?: Fields;
  readonly progress?: string;
  readonly nodes?: readonly number[];
  readonly last?: number;
  readonly open?: string;
  readonly silent?: true;
  readonly engineStopsReading?: true;
  readonly engineReadsOn?: true;
  readonly engineEnds?: true;
  readonly inputClosed?: true;
}

interface Scenario {
  readonly id: string;
  readonly about: string;
  readonly rules: readonly number[];
  readonly needs?: "integers";
  readonly steps: readonly Step[];
}

interface Call {
  readonly promise: Promise<unknown>;
  isOpen: boolean;
}

const { setups, scenarios } = JSON.parse(readSpec("client/scenarios.json")) as {
  readonly setups: Readonly<Record<string, readonly Step[]>>;
  readonly scenarios: readonly Scenario[];
};

/** Do all fields that are expected have these values? With `exact` there may be no others. */
function matches(actual: unknown, expected: unknown, exact: boolean): boolean {
  if (expected === "*") return true;
  if (typeof expected !== "object" || expected === null) return Object.is(actual, expected);
  if (typeof actual !== "object" || actual === null) return false;
  if (Array.isArray(expected) !== Array.isArray(actual)) return false;
  const [has, wants] = [actual as Fields, expected as Fields];
  const names = Object.keys(exact || Array.isArray(expected) ? { ...has, ...wants } : wants);
  return names.every((name) => name in has && name in wants && matches(has[name], wants[name], exact));
}

function assertMatches(actual: unknown, expected: unknown, exact = false): void {
  if (!matches(actual, expected, exact)) assert.deepStrictEqual(actual, expected);
}

/** Puts in the texts that a scenario only describes. */
function unfold(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if ("$repeat" in value) {
    const [text, times] = value.$repeat as [string, number];
    return text.repeat(times);
  }
  if (Array.isArray(value)) return value.map(unfold);
  return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, unfold(field)]));
}

class Play {
  readonly #engine: ScriptedEngine;
  readonly #ids = new Map<string, unknown>();
  readonly #calls = new Map<string, Call>();
  readonly #searches = new Map<string, Search>();
  readonly #taken = new Map<string, Progress[]>();
  #session: Session | undefined;
  #patience = 5000;

  constructor(engine: ScriptedEngine) {
    this.#engine = engine;
  }

  async run(steps: readonly Step[]): Promise<void> {
    for (const step of steps) {
      if (step.setup) await this.run(setups[step.setup] ?? assert.fail(step.setup));
      else if (step.call)
        this.#call(step.call, step); // Without a pause before the next one.
      else await this.#do(step).catch((error) => this.#failed(step, error));
    }
  }

  close(): void {
    this.#session?.close(); // Nobody waits for this, because with a port it takes two seconds.
    this.#engine.end();
  }

  #failed(step: Step, cause: unknown): never {
    throw new Error(`in the step ${JSON.stringify(step).slice(0, 300)}`, { cause });
  }

  async #do(step: Step): Promise<void> {
    if (step.read) await this.#read(step.read, step.as);
    else if (step.result) await this.#result(step.result, step.is);
    else if (step.error) await this.#error(step.error, step.is);
    else if (step.fails) await this.#fails(step.fails, step.why);
    else if (step.progress) await this.#progress(step.progress, step);
    else if (step.open) await this.#open(step.open);
    else if (step.silent) await this.#silent();
    else if (step.engineEnds) this.#engine.end();
    else if (step.inputClosed) await within(5000, "the end of the input", this.#engine.inputClosed);
    else this.#write(step);
  }

  #call(method: string, { as = "", args = {}, timeoutMs }: Step): void {
    const promise = this.#ask(method, as, unfold(args) as Fields, timeoutMs);
    const call = { promise, isOpen: true };
    const ended = (): void => {
      call.isOpen = false;
    };
    promise.then(ended, ended);
    this.#calls.set(as, call);
  }

  #ask(method: string, as: string, args: Fields, timeoutMs: number | undefined): Promise<unknown> {
    const options = { timeoutMs };
    if (method === "open") {
      return this.#engine.connect(options).then((session) => {
        this.#session = session;
        return session.info;
      });
    }
    const session = this.#session ?? assert.fail("no session");
    const { of, clock, discard } = args;
    const search = this.#searches.get(String(of));
    switch (method) {
      case "ping":
        return session.ping(options);
      case "setOptions":
        return session.setOptions((args as unknown as SetOptionsParams).options, options);
      case "legalMoves": {
        const { rules, position } = args as unknown as LegalMovesParams;
        return session.legalMoves(rules, position, options);
      }
      case "search":
        return this.#search(session.search(args as unknown as SearchParams, options), as);
      case "stop":
        return (search ?? assert.fail()).stop({ discard: discard as boolean | undefined, timeoutMs });
      case "ponderHit":
        return (search ?? assert.fail()).ponderHit(clock as Parameters<Search["ponderHit"]>[0], options);
      case "close":
        return session.close();
      default:
        return assert.fail(method);
    }
  }

  #search(search: Search, as: string): Promise<unknown> {
    const taken: Progress[] = [];
    this.#searches.set(as, search);
    this.#taken.set(as, taken);
    (async () => {
      for await (const progress of search.progress) taken.push(progress);
    })();
    return search.result;
  }

  async #read(expected: NonNullable<Step["read"]>, as: string | undefined): Promise<void> {
    const message: Message = await this.#engine.read();
    assert.equal(message.method, expected.method);
    const params = this.#fill(unfold(expected.params ?? {}));
    assertMatches(message.params ?? {}, params, true);
    if (as) this.#ids.set(as, message.id);
  }

  /** Puts in the ids for their names. */
  #fill(value: unknown): unknown {
    if (typeof value === "string" && value.startsWith("$~")) {
      const id = this.#ids.get(value.slice(2));
      if (typeof id === "number") return String(id);
      return Number.isInteger(Number(id)) ? Number(id) : `${id} `;
    }
    if (typeof value === "string" && value.startsWith("$")) {
      return this.#ids.get(value.slice(1)) ?? assert.fail(value);
    }
    if (typeof value !== "object" || value === null) return value;
    if ("$number" in value) return `$number ${value.$number}`; // For textOf().
    if (Array.isArray(value)) return value.map((entry) => this.#fill(entry));
    return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, this.#fill(field)]));
  }

  #write(step: Step): void {
    const engine = this.#engine;
    if (step.writeMany) {
      this.#patience = 30_000;
      const search = this.#ids.get(step.of ?? "");
      for (let nodes = 1; nodes <= step.writeMany; nodes++) {
        engine.write({ jsonrpc: "2.0", method: "progress", params: { search, stats: { nodes } } });
      }
    } else if (step.writeLong) {
      const params = { search: this.#ids.get("s"), "x-pad": "" };
      const text = JSON.stringify({ jsonrpc: "2.0", method: "progress", params });
      const pad = "a".repeat(step.writeLong - text.length);
      engine.write({ jsonrpc: "2.0", method: "progress", params: { ...params, "x-pad": pad } });
    } else if (step.write && step.pieces === undefined && step.end === undefined) {
      engine.write(this.#fill(step.write));
    } else {
      assert.ok(engine instanceof StreamEngine);
      this.#writeBytes(engine, step);
    }
  }

  #writeBytes(engine: StreamEngine, step: Step): void {
    if (step.write) {
      const bytes = Buffer.from(JSON.stringify(this.#fill(step.write)) + (step.end ?? "\n"));
      const size = step.pieces ?? bytes.length;
      for (let at = 0; at < bytes.length; at += size) engine.writeBytes(bytes.subarray(at, at + size));
    } else if (step.writeAll) {
      const lines = step.writeAll.map((message) => `${JSON.stringify(this.#fill(message))}\n`);
      engine.writeText(lines.join(""));
    } else if (step.writeHex) {
      engine.writeBytes(Buffer.from(step.writeHex, "hex"));
    } else if (step.engineStopsReading) {
      engine.stopReading();
    } else if (step.engineReadsOn) {
      engine.readOn();
    } else if (step.writeText) {
      engine.writeText(unfold(step.writeText) as string);
    } else {
      assert.fail("an unknown step");
    }
  }

  #ending(name: string): Promise<unknown> {
    const { promise } = this.#calls.get(name) ?? assert.fail(name);
    return within(this.#patience, `the end of ${name}`, promise);
  }

  async #result(name: string, is: Fields = {}): Promise<void> {
    assertMatches((await this.#ending(name)) ?? {}, is);
  }

  async #error(name: string, { data = {}, ...is }: Fields = {}): Promise<void> {
    await assert.rejects(this.#ending(name), (error) => {
      assert.ok(error instanceof EngineError, String(error));
      const { kind, ...rest } = error.data;
      assertMatches({ kind: error.kind, code: error.code, message: error.message }, is);
      assert.equal(kind, error.kind);
      assertMatches(rest, data, true);
      return true;
    });
  }

  async #fails(name: string, why: string | undefined): Promise<void> {
    await assert.rejects(this.#ending(name), (error) => {
      if (why === "invalid") {
        assert.ok(error instanceof TypeError, String(error));
      } else {
        assert.ok(error instanceof SessionError, String(error));
        assert.equal(error.reason, why);
      }
      return true;
    });
  }

  async #progress(name: string, { nodes, last }: Step): Promise<void> {
    const taken = this.#taken.get(name) ?? assert.fail(name);
    const seen = (): number[] => taken.flatMap(({ stats }) => stats?.nodes ?? []);
    if (nodes) {
      await until(this.#patience, `progress ${nodes}`, () => seen().length >= nodes.length);
      assert.deepEqual(seen(), nodes);
    } else {
      await until(this.#patience, `progress ${last}`, () => seen().at(-1) === last);
      assert.deepEqual(
        seen(),
        seen().toSorted((a, b) => a - b),
      );
    }
  }

  async #open(name: string): Promise<void> {
    await sleep(50);
    assert.ok(this.#calls.get(name)?.isOpen, `${name} has ended`);
  }

  async #silent(): Promise<void> {
    await sleep(50);
    assert.equal(this.#engine.unread, 0);
  }
}

function uses({ steps }: Scenario, ...names: readonly (keyof Step)[]): boolean {
  return steps.some((step) => names.some((name) => step[name] !== undefined));
}

/** Scenarios about bytes and lines are for streams only, and those about lengths not for workers. */
const transports = [
  { name: "streams", Engine: StreamEngine, plays: () => true },
  {
    name: "a socket",
    Engine: SocketEngine,
    plays: (scenario: Scenario) =>
      !uses(scenario, "pieces", "writeAll", "writeText", "writeHex", "engineStopsReading"),
  },
  {
    name: "a port",
    Engine: PortEngine,
    plays: (scenario: Scenario) =>
      !(
        uses(
          scenario,
          "pieces",
          "writeAll",
          "writeText",
          "writeHex",
          "writeLong",
          "engineStopsReading",
        ) ||
        JSON.stringify(scenario).includes("$number") ||
        scenario.steps.some(({ why }) => why === "tooLong")
      ),
  },
];

for (const { name, Engine, plays } of transports) {
  // JavaScript does not tell integers from other numbers.
  for (const scenario of scenarios.filter(({ needs }) => needs !== "integers").filter(plays)) {
    test(`${scenario.id}, over ${name}: ${scenario.about}`, { timeout: 60_000 }, async () => {
      const play = new Play(new Engine());
      try {
        await play.run(scenario.steps);
      } finally {
        play.close();
      }
    });
  }
}
