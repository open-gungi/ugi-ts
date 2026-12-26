# ugi-client

A TypeScript library for programs that use a Gungi engine: a website, a desktop app, a match runner. It
starts the engine, asks it for moves, and stops it, over the Universal Gungi Interface (UGI), a protocol
like UCI. It does not know the rules of Gungi; it asks the engine.

**This is a 0.1 draft.** It speaks version 0.1 of the protocol, which is a draft too, and both may still
change in ways that break programs. The package is not published yet, and its name may change.

- For Node 22 and later, and for browsers since 2024. ES modules only, with types.
- No dependencies.
- Engines that are programs, web workers, servers with a WebSocket, or anything with two byte streams.

## Adding it

As long as the package is not published, build it from a copy of this repository:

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

**Using it.** The params and results are those of the [protocol](spec/ugi.md), whose types the package exports.

| | |
|---|---|
| `session.info` | What the engine says about itself: its name, rules, limits, features and options. |
| `session.ping()`, `session.setOptions(options)`, `session.legalMoves(rules, position)` | Ask, and give a promise of the answer. |
| `session.search(params)` | Gives a `Search` at once. `search.result` is a promise, and `search.progress` can be looped over with `for await`. `search.stop()`, `search.stop({ discard: true })` and `search.ponderHit(clock)` go to the engine. |
| `session.close()` | Tells the engine to quit, and kills it if it has not ended two seconds later. Gives its exit code if it is a program, or `null` if it had to be killed. With a worker or a port, whose end cannot be seen, it always takes the two seconds. `await using` does the same. |
| `parseMove`, `formatMove`, `parseBoard`, `formatBoard` | Between the text of moves and boards, and values. |

**Time limits.** Everything that asks takes `{ timeoutMs }`. `search` also takes `{ signal }`, an
`AbortSignal`. When the time is up or the signal comes, the call fails and the engine is told to stop the
search.

**Failures.** There are two kinds:

- An `EngineError` is the engine's own answer to one call, such as `illegalMove`, with its `kind`, `code`,
  `message` and `data`. The session goes on.
- A `SessionError` says that there is no answer, and why, in its `reason`. After `broken` (the engine does not
  keep to the protocol), `ended` (it ended by itself; see `exitCode`) and `closed`, the session is over, and
  every later call fails in the same way. After `timeout` and `tooLong` (requests end at 1 MiB) it goes on.

Params that the protocol does not allow, such as `{ timeMs: 12.5 }`, fail with a `TypeError`. They are not sent,
and the session goes on.

One breach of the protocol goes unnoticed: an engine that writes `3.0` for an integer. After `JSON.parse` that
is the same as `3`.

**Closing.** Node does not end while an engine runs, so do not forget to close the session. If the program
loses the session object, its engine is ended when the object is collected as garbage.

**On Windows,** `.bat` and `.cmd` files are no programs. Start `cmd.exe` with the arguments `/c` and the file.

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
| Linux, x86-64, Node 22, 24 and 26 | All tests. |
| Linux on ARM, macOS, Windows | Nothing yet. The library has no code of its own for them. On Windows, Node quotes the arguments and ends the engine with `TerminateProcess`. |
| Browsers | Nothing yet. The core is compiled without the types of Node, and a test shows that it imports nothing. The connection for workers is tested with the `MessageChannel` of Node, that for WebSockets with an imitation of one. |

## Licence

[MIT](LICENSE)
