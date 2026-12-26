# ugi-client

A TypeScript library for programs that use a Gungi engine: a website, a desktop app, a match runner. It
starts the engine, asks it for moves, and stops it, over the
[Universal Gungi Interface](https://github.com/open-gungi/ugi) (UGI), a protocol like UCI. It does not know the
rules of Gungi; it asks the engine.

**This is a 0.1 draft.** It speaks version 0.1 of the protocol, which is a draft too, and both may still
change in ways that break programs. The package is not published yet, and its name may change.

- For Node 22 and later, and for browsers since 2024. ES modules only, with types.
- No dependencies.
- Engines that are programs, web workers, servers with a WebSocket, or anything with two byte streams.

## Adding it

As long as the package is not published, build it from a copy of its
[repository](https://github.com/open-gungi/ugi-ts):

```sh
npm ci
npm pack        # makes ugi-client-0.1.0.tgz
cd ../your-program && npm install ../ugi-ts/ugi-client-0.1.0.tgz
```

With nix, `packages.default` of the flake has the package in `lib/node_modules/ugi-client`.

## Example

```ts
import { EngineError } from "ugi-client";
import { start } from "ugi-client/node";

const [command = "my-engine", ...args] = process.argv.slice(2);
const session = await start(command, args);
try {
  console.log(`${session.info.engine.name} is ready.`);

  const search = session.search({
    rules: { format: "advanced", ruleset: "ligungi-0.26" },
    position: { moves: ["M*e1", "M*e9"] },
    limits: { timeMs: 2000 },
  });
  for await (const { stats } of search.progress) {
    console.log(`${stats?.nodes} nodes so far`);
  }
  const { move } = await search.result;
  console.log(`It plays ${move}.`);
} catch (error) {
  if (!(error instanceof EngineError)) throw error;
  console.log(`It refuses: ${error.message} (${error.kind})`);
} finally {
  await session.close();
}
```

## The parts

**Opening a session.** Each of these gives a promise of a `Session`, once the engine has introduced itself:

| | The engine is |
|---|---|
| `start(command, args, options)`, from `ugi-client/node` | a program. `options` may have `cwd`, `env`, and `onStderr`, which is given what the engine writes to standard error. |
| `connectWorker(worker, options)` | a `Worker`, or whoever has the other end of a `MessagePort`. The workers of `node:worker_threads` need a port, from a `MessageChannel`. |
| `connectWebSocket(socket, options)` | a server. The socket may still be connecting. |
| `connect({ readable, writable }, options)` | at the other end of two byte streams. |

**Using it.** The params and results are those of the [protocol](https://github.com/open-gungi/ugi/blob/main/ugi.md), whose types the package exports.

| | |
|---|---|
| `session.info` | What the engine says about itself: its name, rules, limits, features and options. |
| `session.ping()`, `session.setOptions(options)`, `session.legalMoves(rules, position)` | Ask, and give a promise of the answer. |
| `session.search(params)` | Gives a `Search` at once. `search.result` is a promise, and `search.progress` can be looped over with `for await`. `search.stop()`, `search.stop({ discard: true })` and `search.ponderHit(clock)` go to the engine. |
| `search.use(async (search) => { ... })` | Gives the search to a function, and stops it when the function has ended. |
| `session.close()` | Tells the engine to quit, and kills it if it has not ended two seconds later. Gives the exit code of a program, or the name of the signal that ended it, such as `"SIGSEGV"`, or `null` if it had to be killed. With a worker or a port, whose end cannot be seen, it always takes the two seconds. |
| `parseMove`, `formatMove`, `parseBoard`, `formatBoard` | Between the text of moves and boards, and values. |

**Letting go of a search.** A program that leaves the loop over the progress, by `break` or by an error of its
own, does not end the search. It goes on until it reaches its limits, and an engine runs one at a time: the next
search fails as `busy`. `use` stops it, however the function is left:

```js
const enough = await session.search(params).use(async (search) => {
  for await (const progress of search.progress) if (isEnough(progress)) return progress;
});
```

`await using search = session.search(params)` does the same at the end of its block, and
`await using session = await start(command)` closes a session. Node knows `await using` from version 24 on; for
Node 22 and for browsers a compiler has to translate it, as TypeScript does.

**Progress** that the program does not take waits, up to 256 messages and 16 MiB for each search. Then the oldest
are left out.

**Time limits.** Everything that asks takes `{ timeoutMs }`, which counts from the call. `search` also takes
`{ signal }`, an `AbortSignal`. When the time is up or the signal comes, the call fails at once, and the engine
is told to stop the search.

**Failures.** There are two kinds:

- An `EngineError` is the engine's own answer to one call, such as `illegalMove`, with its `kind`, `code`,
  `message` and `data`. The session goes on.
- A `SessionError` says that there is no answer, and why, in its `reason`. After `broken` (the engine does not
  keep to the protocol), `ended` (it ended by itself; see `exitCode` and `signal`) and `closed`, the session is
  over, and every later call fails in the same way. After `timeout` and `tooLong` (requests end at 1 MiB) it
  goes on.

Params that the protocol does not allow, such as `{ timeMs: 12.5 }`, fail with a `TypeError`. They are not sent,
and the session goes on.

An error that `onStderr` throws is an uncaught exception, which ends the program unless it listens for
`uncaughtException`. If it does, the reading and the session go on.

One breach of the protocol goes unnoticed: an engine that writes `3.0` for an integer. After `JSON.parse` that
is the same as `3`.

**Closing.** Node does not end while an engine runs, so do not forget to close the session. If the program
loses the session object, its engine is ended when the object is collected as garbage. Programs that the engine
has started are its own affair: they are not ended with it.

**On Windows,** `.bat` and `.cmd` files are refused, with the code `EINVAL`: a shell would run them, and read the
arguments in its own way. Start the program that such a file starts, for example `python` with the script.

## Working on it

```sh
npm ci
npm test              # builds, and runs all tests, some with real programs
npm run generate      # makes src/generated/ again from spec/
```

`npm run lint` and `npm run format` need [Biome](https://biomejs.dev) 2.4 on the path. `nix develop` has
everything, and `nix flake check` runs all checks.

`spec/` is a copy of the protocol, its schemas and the tests that all client libraries share. It is not
edited here.

### What is tested where

| | |
|---|---|
| Linux on x86-64, with Node 22, 24 and 26 | All tests, with every change. |
| macOS on ARM and Windows on x86-64, with Node 22 and 26 | The same, but on Windows without the tests of signals. |
| Browsers | Nothing yet. The core is compiled without the types of Node, and a test shows that it imports nothing. The connection for workers is tested with the `MessageChannel` of Node, that for WebSockets with an imitation of one, and by hand with the `WebSocket` of Node and a real server. |

## Licence

[MIT](https://github.com/open-gungi/ugi-ts/blob/main/LICENSE)
