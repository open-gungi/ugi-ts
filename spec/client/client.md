# UGI client libraries: what they do, and the tests they share

For version 0.1 of [ugi.md](../ugi.md). There are four libraries: [TypeScript](https://github.com/open-gungi/ugi-ts), [Python](https://github.com/open-gungi/ugi-py), [Rust](https://github.com/open-gungi/ugi-rs) and [C++](https://github.com/open-gungi/ugi-cpp). Each lets a program use a UGI engine: start it, ask it, stop it. None of them knows the rules of Gungi. This text says what they have in common, so that they behave alike, and gives the tests that each has to pass. What it leaves open is up to the language: a library should feel at home in its own.

| File | What it is |
|---|---|
| `scenarios.json` | Conversations with a scripted engine: what the program calls, what the engine then reads, what it answers, and how the calls end. |
| `vectors.json` | Values to parse, to refuse and to write: results, params, moves, boards. |
| `../ugi.types.schema.json` | The types are generated from it. |

## 1. The library

| | |
|---|---|
| Start | `start(command, args, options)` starts a program and does the handshake. `connect(stream)` does the same over a pair of byte streams that somebody else has opened; the tests use it. TypeScript has besides a connection that carries whole messages, for web workers and WebSockets; rule 10 does not concern it, and the limit of 1 MiB holds for a WebSocket in both directions, but not for a worker. |
| `info` | The result of `initialize`. |
| `ping()`, `setOptions(options)`, `legalMoves(rules, position)` | Send the request; the result, or an error. |
| `search(params)` | Gives a **search** at once, without waiting: its `result`, its `progress`, `stop(discard)` and `ponderHit(clock)`. |
| `close()` | Ends the session (rule 12). When the engine is a program, it gives its exit code, or nothing if the library had to kill it. If a signal ended it that did not come from the library, that is told the way the language tells it, but never as nothing. |
| `parseMove`, `formatMove`, `parseBoard`, `formatBoard` | Section 6 of the protocol: text to values and back. |

Names follow the language (`legal_moves` in Python and Rust). Types for params, results and errors are generated; a program never builds a message by hand. A library may let the program send and read `x-` fields.

## 2. The rules

Each has a number, and each scenario names those it tests.

1. **Handshake.** `initialize` is the first message, with the versions the library speaks. Nothing else is sent before its answer. An error in answer to it is passed on, and ends the session. If the engine picks a version that was not offered, that is a broken engine (rule 9).
2. **Order and ids.** Every method, `connect` and `close` too, returns at once, has sent its message by then or put it in line to be sent, and gives something to wait for; messages go out in the order of the calls. Every request has an id that this session has not used. Answers are matched by id and may come in any order, also to calls from several threads.
3. **What is sent** fits `ugi.schema.json`, and what section 2 of the protocol asks of a message. A field without a value is left out, never `null`. Integers have no decimal point. What the program gave arrives as it was given, and nothing is added, no defaults either. Params that do not fit are a mistake of the program: the call fails as `invalid` before anything is sent, in the way in which the language reports such mistakes, and the session goes on. What the types already make impossible needs no check. An integer beyond 2^53 - 1 in `setOptions` does not fit either, which the schema cannot say, in languages that tell integers from other numbers. **After the end of the session this comes first:** every call fails with the session's error, also one whose params do not fit, and one that would be too long to send (rule 14). A library looks whether the session has ended before it looks at the call.
4. **Two kinds of failure.** An `error` from the engine fails that call alone, with its `kind`, `code`, `message` and `data`; the session goes on. When the session ends, every open call fails with a session error that says why (`broken`, `ended`, `closed`), and so does every later call, at once.
5. **Progress** reaches the program in the order it was sent, and only while its search is open. None is added after the result; what came before it can still be taken. Progress that comes although the program said `progress: false` is passed on like any other.
6. **A slow program.** If the program does not take progress as fast as it comes, the library leaves some out, but never the newest, and never holds up answers for it. What waits for one search is limited in number and in size: never more than 1,000 messages, and never more than 16 MiB, counted as the bytes of their lines as they were read. When there is too much, the oldest go first. None is left out while fewer than 64 wait and the limit of 16 MiB allows it.
7. **Stop.** `stop()` may be called at any time, also twice, and after the end of the search. The search still ends through its own result, or with the engine's error `cancelled` after `discard`.
8. **What an engine may add.** Fields and notifications that the library does not know are ignored. So is a field that means nothing where it stands, whatever it holds, if the schema lets it pass: `status` in an error that is not `gameOver`, or `winner` in a status that is not over. Entries of `rules`, `limits`, `features` and `options` that the library does not know stay in `info` and do no harm; of their fields those stay that the types of the language have.
9. **A broken engine** ends the session as `broken`; section 2 of the protocol says what that is. A line that is no JSON or no UTF-8, also one with something behind the message, be it a NUL; a byte order mark, and half of a surrogate pair; a message longer than 1 MiB; a response with neither or both of `result` and `error`; a result, an error or a progress that does not fit the schema; an id or a progress without an open request. An id fits only if it is the same value of the same type: `"2"` is not `2`. In JavaScript `2.0` is `2`, there and in every other integer, and that is all right. A web worker sends no text: there a library need not look for half of a surrogate pair. The error quotes the start of what was read.
10. **Reading.** Messages may arrive in pieces, or many at once. `\r\n` and empty lines are fine; a line of blanks is not empty. A message of exactly 1 MiB, counted in bytes without the end of its line, is read, and one of 100 levels too. A deeper one may be read or be `broken`, and never crashes the program.
11. **Time limits.** Each call takes an optional time limit. It counts from the call; a library whose language gives the limit to the waiting counts from the start of the waiting, and says so. When it passes, the call fails with `timeout`, there and then, and a search is stopped with `discard`. A late answer or progress for it is dropped, and the session goes on. A time limit on the handshake ends the session. That call fails at once too: the engine still gets its two seconds (rule 12), but the caller does not wait for them.
12. **Closing.** `close()` sends `quit`, behind everything that was called before it, closes the engine's input at once (without `quit` while `initialize` has no answer; after an answer that is an error or does not fit, both are allowed), waits up to two seconds for the program to end, and then kills it. The two seconds count from the call of `close()`, not from when `quit` was written: an engine that never reads is ended too, and what still waits for it is dropped. Where the end cannot be seen, as with a web worker or a message port, it waits the whole two seconds. The same goes for a session that ends as `broken`. Open calls fail as `closed`. It may be called twice. That the library had to kill the engine and that a signal from elsewhere ended it can be told apart, here and in the error of the session. A program that forgets to call it leaves no engine behind when the session object goes away, as far as the language allows.
13. **Programs.** The engine is started from a list of arguments, never through a shell. Its standard error is read all the time, and given to the program if it wants it. An engine that writes a lot while the library writes a lot must not lead to a standstill, and writing to an engine that is gone must not end the program (`SIGPIPE`). If the engine ends by itself, that is `ended`, with its exit code. It has ended when its process has ended, also if a program that it started still holds its pipes. What it wrote before is still read, for at most one second. An engine that closes only its output gets the two seconds of rule 12, and is then `ended`, without a code if it had to be killed. What the program's own function for the standard error throws never stops the reading; what becomes of that error, the library says. What the engine has started is its own affair: the library does not end it. On Windows batch files are refused, because a shell would run them, also under names such as `x.bat.` and `x.bat ` that Windows takes for the same.
14. **Too long to send.** A request that would be longer than 1 MiB, in bytes, fails before anything is sent, and the session goes on.
15. **Cancelling and letting go.** Where the language has a way to give up waiting (`AbortSignal`, cancelling a task, dropping a future), giving up a search stops it with `discard`. The same happens when the program lets go of a search that still runs, where the language can tell. Elsewhere there is a form with a block, which stops the search when the block is left in whatever way, and the README says what happens without it: the search goes on, and the next one is `busy`.

## 3. The shared tests

### 3.1 Scenarios

`scenarios.json` has `setups`, lists of steps by name, and `scenarios`, each with `id`, `about`, `rules` (the numbers above) and `steps`. One with `"needs": "integers"` is only for languages that tell integers from other numbers, so not for TypeScript. A test runs the steps in order, against streams in memory whose other ends it holds itself. Where a step waits, it waits up to five seconds, and up to thirty behind `writeMany`.

| Step | What the test does |
|---|---|
| `{"setup": name}` | The steps of that setup. |
| `{"call": method, "as": name, "args": {...}, "timeoutMs": n}` | Calls the library as a program would, and goes on as soon as the call has returned, without waiting for its answer. `method` is `open` (`connect`), `ping`, `setOptions`, `legalMoves`, `search`, `stop`, `ponderHit` or `close`. `args` are the params of the protocol; for `stop` and `ponderHit`, `of` is the name of the search. |
| `{"read": {...}, "as": name}` | The next message from the library, waited for if need be, has this `method` and exactly these `params`; if `params` is missing here, it has none or `{}`. `"*"` stands for any value. `name` now stands for its id. |
| `{"write": {...}}` | The engine sends this message. `"$name"` stands for the id of that name, and `"$~name"` for the same as the other type: `"7"` for 7 and 7 for `"7"`, or a text that is no number with a blank behind it. `"pieces": n` sends it in pieces of n bytes, `"end": "\r\n"` ends the line so. |
| `{"writeAll": [...]}` | Sends several messages in one piece. |
| `{"writeText": "..."}`, `{"writeHex": "..."}` | Sends exactly these characters or bytes. |
| `{"writeLong": n}` | Sends a `progress` for the search `s` that is n bytes long without the end of the line: the message `{"jsonrpc":"2.0","method":"progress","params":{"search":ID,"x-pad":"aaa..."}}`. |
| `{"writeMany": n, "of": name}` | Sends n messages of `progress` with `stats.nodes` from 1 to n. |
| `{"result": name, "is": {...}}` | The call has ended, or ends in time, with this result. Every field given here is there, with this value; fields that the types do not have (`later`, `x-…`) are not looked at. |
| `{"error": name, "is": {...}}` | The same with an error from the engine: `kind`, `code`, `message`, and `data` without `kind`. |
| `{"fails": name, "why": reason}` | The same with a failure of the library: `broken`, `ended`, `closed`, `timeout`, `tooLong` or `invalid`. |
| `{"progress": name, "nodes": [...]}` | The progress that the program has taken for that search has, or has in time, exactly these `stats.nodes`, in this order; messages without `stats` do not count. With `"last": n` only: the newest is n, and the order is rising. The test takes progress all the time, from the call on. |
| `{"open": name}` | The call has not ended. The test looks for 50 ms. |
| `{"silent": true}` | The library has sent nothing more. The test looks for 50 ms. |
| `{"engineStopsReading": true}` | From now on the engine takes nothing from its input. The stream to it has room for less than 1,000,000 bytes, or for none: what is more cannot be written and has to wait, as with a full pipe. |
| `{"engineReadsOn": true}` | It takes its input again, from where it stopped. |
| `{"engineEnds": true}` | The engine closes its output. |
| `{"inputClosed": true}` | The library has closed the engine's input, or does within five seconds. |

`{"$repeat": ["a", 1000]}` in place of a text is that text repeated so often. `{"$number": "1e999"}` in place of a value is a number that stands in the line exactly so.

In the [repository of the protocol](https://github.com/open-gungi/ugi), `tools/check_client_tests.py` plays all of them against a small client, and against the same client with one fault at a time: each is found.

### 3.2 Vectors

| List | Test |
|---|---|
| `results` | Each has `type`, `value` and `ok`. As the `result` of a fitting request, as its `error` (type `Error`), or as `params` of `progress` (type `Progress`, without `search`), a value that is `ok` reaches the program with every field that the types have, and the others end the session as `broken`. |
| `params` | Each has `type` and `value`. Read into the library's own type and written again, it is the same JSON, field by field, without `null` and without a decimal point in integers. |
| `moves` | Each has `text` and `move`, or `move: null` for text that is no move. `parseMove` and `formatMove` go both ways. |
| `boards` | Each has `text` and `squares`, or `squares: null`. The same for `parseBoard` and `formatBoard`. |

A move is one of `{"kind":"done"}`, `{"kind":"drop","piece":"T","to":"e4","betray":[1],"done":true}` and `{"kind":"board","from":"e3","to":"e4","action":"move" | "stack" | "capture","betray":[1,2]}`; `betray` is `[]` if nobody changes sides, and `done` is `false` without `!`. In a language with sum types it is one. `squares` has only the occupied squares, each with its tower from bottom to top: `{"e4":"nT"}`.

Every move in `../conformance/cases.json` goes both ways as well.

### 3.3 With a real program

Each library has a small engine of its own for its tests, in its own language, started as a real program. It takes its behaviour from its first argument. Each test has a time limit of ten seconds and leaves no process behind.

| | The engine | The test |
|---|---|---|
| P1 | behaves well | open, search with progress, stop, close; its exit code is 0 |
| P2 | writes 10 MiB to standard error before it answers | the answer comes; the program can get at the text |
| P3 | sends 20,000 `progress` at once, then the result, while the program takes none | the result comes |
| P4 | reads nothing for 300 ms and writes 1 MiB meanwhile | a request of 900 KiB gets through, and nothing stands still |
| P5 | ends with code 3 in the middle of a search | `ended` with code 3; later calls fail at once |
| P6 | ignores `quit` and the end of its input | `close()` returns within five seconds and the process is gone; the same when the engine has written nonsense before |
| P7 | gets the arguments `a b`, `"`, `*`, `$HOME` and an empty one | they arrive unchanged |
| P8 | does not exist | `start` fails with an error that names it |
| P9 | behaves well | 8 threads or tasks send 100 `ping` each at the same time; all are answered |
| P10 | writes the result of a search and ends at once | the result arrives, then the session is `ended` |
| P11 | reads nothing at all while the program sends 200 requests of 10 KiB | `close()` returns within five seconds |
| P12 | two of them at once, both well behaved | closing the first ends it with code 0 while the second goes on |
| P13 | has ended, unnoticed so far | the next call fails, and the program goes on |
| P14 | ignores `quit`, but ends with code 0 when its input is closed | `close()` gives 0: the engine was not killed |
| P15 | behaves well | the session object goes away without `close()`; the process ends (where the language allows) |
| P16 | answers `initialize`, reads nothing for 300 ms, and then reads to the end of its input and answers nothing; it ends with code 0 if that was 200 `search` with `seed` from 1 to 200 in this order, then `quit`, and nothing else, and with code 1 if not | the program sends these 200 searches at once, each with a `game` of 10 KiB, gives none of them up, and calls `close()` right behind the last; `close()` gives 0 |
| P17 | answers `initialize`, never reads again and does not end by itself | the program sends searches as in P16 and calls `close()`; it gives nothing, not before 1.9 seconds and within five; the process is gone, and all searches have failed as `closed` |
| P18 | before it answers `initialize`, it starts a child that gets its pipes and ends by itself after five seconds; in a search it sends one `progress` and ends with code 3 | the progress arrives, and within two seconds of the call the search fails as `ended` with code 3 |
| P19 | ends itself with `SIGKILL` in a search (where the system has signals) | the search fails as `ended`; its error and `close()` tell of the signal, and not what they tell of an engine that the library had to kill (P17) |
| P20 | behaves well, and answers `busy` to a `search` while another one runs | the program starts an `infinite` search, takes its first progress and lets go of it; then a second search gives its move. Where the language cannot tell, the program leaves the block form of rule 15, once at its end and once by an error of its own |

### 3.4 The library itself

- The generated types are what the generator makes of the vendored schema today. A test makes them again and compares.
- `spec/`, the copy of the protocol, is whole and unchanged: a test compares every file with `spec/SHA256SUMS`, and finds none that is not named there. `spec/SOURCE` says which version it is.
- Format, linter and type checker are clean, with their strict settings.
- The README says what the rules leave to the library: from when a time limit counts (rule 11), what becomes of an error in the program's function for the standard error (rule 13), and what happens to a search that the program lets go of (rule 15).
- The example in the README is run as a test.
