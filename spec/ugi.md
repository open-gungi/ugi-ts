# Universal Gungi Interface (UGI)

**Version 0.1, draft of 2026-12-26.** Everything here may still change. The words MUST, SHOULD and MAY are used as in RFC 2119.

UGI lets any program that shows or runs Gungi games (the *client*: a website, a desktop app, a match runner) use any Gungi engine (the *engine*). The engine is asked one kind of question: what would you play here? The client keeps the game, the clocks and the result.

The parts that go with this text:

| File | What it is |
|---|---|
| `ugi.schema.json` | A JSON Schema for every message, to check messages with. |
| `ugi.types.schema.json` | The same params, results and errors in a form that code generators can read, made from the first by `tools/make_types.py`. Types for each language are generated from it. What is around them (`id`, `method`, `x-` fields, leaving out absent fields but writing `"winner": null` for a draw) is written by hand. |
| `examples/` | Complete sessions: `session.jsonl` is the one below, `methods.jsonl` uses every method. |
| `conformance/cases.json` | Positions with their complete lists of legal moves, for engines to test themselves. |
| `client/` | What a client library does, and the tests that all of them share: `client/client.md`. |

This text and all these parts are under the MIT license, Copyright (c) 2026 chessai.

## 1. A session

`>` is the client, `<` the engine. The arrows are not part of the messages.

```session
> {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"versions":["0.1"],"client":{"name":"Match runner","version":"1.0"}}}
< {"jsonrpc":"2.0","id":1,"result":{"version":"0.1","engine":{"name":"Example","version":"2.3"},"rules":[{"format":"advanced","ruleset":"ligungi-0.26"}],"limits":["timeMs","nodes"],"features":[],"options":[{"name":"threads","type":"integer","default":1,"min":1,"max":64}]}}
> {"jsonrpc":"2.0","id":2,"method":"setOptions","params":{"options":{"threads":4}}}
< {"jsonrpc":"2.0","id":2,"result":{}}
> {"jsonrpc":"2.0","id":3,"method":"search","params":{"game":"g1","rules":{"format":"advanced","ruleset":"ligungi-0.26"},"position":{"moves":["M*e1","M*e9"]},"limits":{"timeMs":2000}}}
< {"jsonrpc":"2.0","method":"progress","params":{"search":3,"lines":[{"moves":["F*d2","F*f8"],"score":{"wdl":[0.5,0.18,0.32]}}],"stats":{"nodes":410,"timeMs":1000}}}
< {"jsonrpc":"2.0","id":3,"result":{"move":"P*e3","lines":[{"moves":["P*e3","P*e7"],"score":{"wdl":[0.51,0.17,0.32]}}],"stats":{"nodes":830,"timeMs":1990}}}
> {"jsonrpc":"2.0","id":4,"method":"search","params":{"game":"g1","rules":{"format":"advanced","ruleset":"ligungi-0.26"},"position":{"moves":["M*e1","M*e9","P*e3","P*e2"]},"limits":{"timeMs":2000}}}
< {"jsonrpc":"2.0","id":4,"error":{"code":5,"message":"move 4, P*e2, is not legal: Black places on ranks 7 to 9","data":{"kind":"illegalMove","index":3,"move":"P*e2"}}}
> {"jsonrpc":"2.0","method":"quit"}
```

## 2. Transport

UGI is one stream of messages in each direction. How they travel depends on where the engine runs:

| Engine | Messages |
|---|---|
| A program (`.exe` or any other) | The client starts it. Each message is one line of UTF-8 on standard input or output, ended by `\n`, with no line break inside. The engine MUST flush after each message. |
| A web worker | `postMessage` with the message as an object, not as text. A field whose value is `undefined` counts as absent. |
| A server | One WebSocket text frame for each message. Closing the socket counts as `quit`. |

An engine that is a program:
- MUST write nothing but messages to standard output. Standard error is free for logs.
- MUST accept `\r\n` as the end of a line, and skip empty lines. A line of blanks is not empty, and no message either.
- MUST end when standard input closes, as after `quit`.

No message is longer than 1 MiB, in either direction, and both sides MUST accept messages up to that length.

Some things are read by one program and not by another, or not by both alike. So a message, of the client or of the engine,
- MUST NOT begin with a byte order mark,
- MUST NOT have half of a surrogate pair in any text, also not as an escape such as `\ud800` alone,
- MUST NOT have a number that is too large for a double, such as `1e999`,
- MUST NOT have the same name twice in one object,
- MUST NOT have more than 100 levels of objects and lists, of which the message itself is the first.

**When an engine breaks the rules,** the client ends the session: all its open requests fail, and it closes the engine's input and then ends the program. It does so over
- a line that is no JSON, or a longer message;
- a message that `ugi.schema.json` does not allow, or an integer that is written otherwise than section 3 says, if the client's language can tell;
- a byte order mark, half of a surrogate pair anywhere in a message, or a number too large for a double in a field that the schema knows;
- an `id` without an open request, `null` included. An engine that cannot read a line says so with `"id": null` (section 9), and the client ends the session over that answer. Both are meant: one of the client's messages has been lost, and nobody can say which.

It does not end the session over what only this text asks for, such as moves in their order or a sum of 1. If a name stands twice in an object, or a number too large in a field that the schema does not know, it MAY end the session or go on. It MUST read messages of up to 100 levels; it MAY end the session over deeper ones, but MUST NOT crash.

If the engine ends by itself, all open requests fail too. How long a client waits for an answer is its own choice.

## 3. Messages

Messages follow [JSON-RPC 2.0](https://www.jsonrpc.org/specification), so libraries exist in most languages, and a small engine can do without one:

- A **request** has `id`, `method` and mostly `params`. It gets exactly one **response** with the same `id`, holding either `result` or `error`. Only `quit` can leave a request without one.
- A **notification** has a `method` and no `id`. It gets no response, and whoever does not know it ignores it.
- Where a method has no params, `params` may be left out or be `{}`.
- `id` is a string or an integer. A client MUST NOT use an `id` twice in a session.
- Batches (arrays of messages) are not used.

Responses may come in another order than the requests. A client MUST match them by `id`.

**Numbers and missing fields.** Integers are written without a decimal point or exponent, and lie between -(2^53 - 1) and 2^53 - 1, so that every language can hold them. That goes for an integer `id` too, and for the `default`, `min` and `max` of an option of type `integer`. (A JSON Schema takes `3.0` for an integer; this text does not.) A field that has no value is left out; `null` is allowed only where this text names it.

**Unknown fields.** An engine MUST answer a request that has a field it does not know with the error `invalidParams`, and name the field in `data.field`. A spelling mistake must not go unnoticed. A client MUST ignore fields it does not know in what an engine sends, so that engines can say more. A field whose name begins with `x-` is a private extension: whoever does not know it ignores it, in both directions. There is one exception: in `initialize`, an engine ignores fields that it does not know, because the client cannot know yet which version it speaks.

## 4. Methods

| Method | From | Kind | Must an engine have it? |
|---|---|---|---|
| `initialize` | client | request | yes |
| `ping` | client | request | yes |
| `setOptions` | client | request | yes |
| `legalMoves` | client | request | yes |
| `search` | client | request | yes |
| `stop` | client | request | yes |
| `progress` | engine | notification | no |
| `ponderHit` | client | request | with the feature `ponder` |
| `quit` | client | notification | yes |

An engine takes up messages in the order in which they come. A search runs from the moment its request is read until its response is sent, so a `stop` or `ponderHit` right behind a `search` finds it, even if the engine is still getting ready. Its time counts from that moment too (with `ponder`, from `ponderHit`).

An engine MUST go on reading while it searches, and answer `ping` and `stop` without waiting for the search.

### 4.1 `initialize`

The first request of a session, sent once. Until it is answered the client sends nothing else, and an engine answers any other request with `notInitialized`. A client that gives up before that sends no `quit`; it closes the engine's input. The engine MAY take its time here, for example to load a network.

| Param | |
|---|---|
| `versions` | The versions of UGI that the client speaks. |
| `client` | `name` and optionally `version`. |

| Result | |
|---|---|
| `version` | The version that the engine picked from the list. If it speaks none of them, it answers `unsupportedVersion`. |
| `engine` | `name`, and optionally `version`, `author`, `url`. |
| `rules` | The combinations of format and ruleset that the engine plays (section 5). |
| `customRules` | Optional, `true` if it also takes rulesets given as an object (section 5.3). |
| `limits` | The search limits it knows, besides `infinite`: some of `timeMs`, `nodes`, `depth`, `clock`. `timeMs` MUST be among them. |
| `features` | Some of `ponder`, `lines`, `only`, `seed` (section 4.4). |
| `options` | Its options (section 8). |

After `initialize`, the engine uses only what the picked version has, and at most adds fields (section 3). In this result a client skips entries of `rules`, `limits`, `features` and `options` that it does not know.

### 4.2 `ping`

No params. The result is `{}`. It shows that the engine is alive and has dealt with every message before it, except for searches that still run.

### 4.3 `legalMoves`

Params: `rules` and `position`. The result:

| Result | |
|---|---|
| `moves` | Every legal move, sorted by character code. `[]` if the game is over. |
| `turn` | `white` or `black`: who is to move. Left out if the game is over. In a draft the players do not always take turns. |
| `status` | `{"over": false}`, or `{"over": true, "winner": "white" \| "black" \| null, "reason": ...}` (section 5.4). |

Every engine has to know its legal moves anyway. Asking for them is how a client finds out that an engine plays by other rules, before a game is spoilt by it, and how a client without rules of its own runs a game.

During a search the engine answers `legalMoves` at once, either with the result or with `busy`.

### 4.4 `search`

| Param | |
|---|---|
| `rules` | Section 5. |
| `position` | Section 6. |
| `limits` | Section 4.5. |
| `game` | Optional. Any string. The same string means the same game, so the engine may keep what it has learnt; a new string means a new game, and nothing of another game may influence the answer. Without it, the search stands alone. |
| `progress` | Optional, `true` by default. With `false` the engine sends no `progress`. |
| `lines` | Feature `lines`. How many different first moves to report, the best first. 1 by default. |
| `only` | Feature `only`. A list of at least one legal move; the engine considers no other first move. |
| `seed` | Feature `seed`. An integer. With one thread, a limit of `nodes` or `depth` and a new `game` or none, the same seed gives the same answer. |
| `ponder` | Feature `ponder` (section 4.8). |

| Result | |
|---|---|
| `move` | The move to play. It MUST be legal. |
| `lines` | Optional. Each has `moves`, the line the engine expects, and optionally `score` (section 7). The first line begins with `move`. |
| `stats` | Optional. Any of `nodes`, `depth`, `timeMs`. |

The engine does not resign, offer draws or claim them. The client has the score, and decides.

An engine runs one search at a time. If another `search` comes meanwhile, it answers that one with `busy`, and the first goes on. A search is over when its response is sent; from then on the engine takes the next.

If the game is over in the position, the answer is the error `gameOver`.

### 4.5 Limits

`limits` has at least one of these. The search ends as soon as it reaches any one of them. All times in UGI are whole milliseconds; the sender rounds them.

| Limit | |
|---|---|
| `timeMs` | At least 1. The time for this search, from the moment the engine reads the request to its response. |
| `nodes` | An integer. What a node is, each engine decides, so nodes of different engines cannot be compared. |
| `depth` | An integer number of moves by either side. |
| `clock` | The clocks of both players, from which the engine chooses its own time. |
| `infinite` | `true`: until `stop`. It cannot be combined with others. Every engine knows it, so it is not listed in `initialize`. |

`clock` has `white` and `black`, each with `remainingMs`, which is never negative, and optionally `incrementMs` (added after each move) and `byoyomiMs` (time for each move once `remainingMs` is used up). Both are 0 by default. A player with neither time nor byoyomi left has lost on time; the client judges that.

An engine MAY answer sooner than its limits allow, for example with only one legal move, even when the limit is `infinite`.

A limit of this table that the engine did not list gets `unsupportedFeature`. The same goes for the params of features it lacks (section 4.4), unless they have their default value.

### 4.6 `progress`

`params` has `search`, the `id` of the search, and any of `lines` and `stats`, as in the result. An engine SHOULD send no more than ten a second. It MUST NOT send any after its response to that search.

### 4.7 `stop`

Params: `search`, the `id` of a search, and optionally `discard`. The search then ends at once:

- By default, with its normal response: the best move so far.
- With `"discard": true`, with the error `cancelled`.

The engine answers the search first and then `stop`, with `{"stopped": true}`, or with `{"stopped": false}` if no such search runs, which is no error: the search may just have ended. Only then does it take up what came after `stop`. So a client can send `stop` and the next `search` together, and the second is not `busy` because of the first. Every `search` still gets exactly one response, so a late answer can never be mistaken for the answer to the next search.

### 4.8 Pondering

With the feature `ponder`, a client may let the engine think in the opponent's time. It sends a `search` with `"ponder": true`, whose position already has the move it expects from the opponent. Limits do not count yet. The engine MUST NOT send a result before `ponderHit` or `stop`, even if it has nothing left to think about; errors it sends at once. Then:

- The opponent played that move: the client sends `ponderHit` with `search` and, if the limits have a `clock`, the new `clock`. The limits count from here. The result is `{}`, and it comes before that of the search.
- They played another: the client sends `stop` with `"discard": true`.

`ponderHit` gets the error `invalidParams` if no such search runs, if it is no ponder search or was hit before, or if `clock` is missing where the limits have one, or given where they have none.

### 4.9 `quit`

The engine ends its searches, without responses, and then itself.

## 5. Rules

Gungi is played by rules that differ in small ways, and two engines that do not agree on them cannot play each other. So every request that needs rules says which, and an engine MUST answer `unsupportedRules` rather than play by others.

```json
{"format": "advanced", "ruleset": "ligungi-0.26"}
```

### 5.1 Formats

| `format` | Start | Highest tower | May the Marshal stack? |
|---|---|---|---|
| `intro` | fixed | 2 | no, but it may capture |
| `beginner` | fixed | 2 | no, but it may capture |
| `intermediate` | draft | 2 | yes |
| `advanced` | draft | 3 | yes |

Section 6.3 has the start positions. What the pieces do and how a draft goes are in the official rules of 2022 ([English translation](https://planetbanatt.net/docs/gungi_rulebook_en.pdf), and the publisher's [questions and answers](https://www.universal-music.co.jp/other/hunter-gungi__qa/) in Japanese); this text only settles what programs have been found to read differently.

### 5.2 Rulesets

A ruleset is a name for six settings:

| Setting | Values | `ligungi-0.26` | `gungijs-3.6` |
|---|---|---|---|
| `draftDone` | `own-turn`: a player says "done" instead of placing a piece. `with-placement`: together with their last placement. | `own-turn` | `with-placement` |
| `draftEnd` | `second-player-done`: when the second player is done, the draft ends for both. `both-done`: when both are. `all-placed`: nobody says "done", all pieces are placed. | `second-player-done` | `second-player-done` |
| `firstMove` | Who moves first after the draft: `first-player`, `second-player`, `first-done` or `last-done`. | `first-player` | `first-player` |
| `betrayal` | Which enemy pieces in a tower change sides when a Tactician betrays them. `all`: every one, so the hand has to match each of them. `any`: any of them that the hand can match. `any-if-all`: any of them, but only if the hand could match every one. | `all` | `any-if-all` |
| `exposeMarshal` | May a player make a move after which their own Marshal can be taken? | `false` | `true` |
| `plyLimit` | The number of moves by either side, "done" included, after which the game is a draw, or `null`. The draft counts. | `null` | `null` |

`ligungi-0.26` is what [ligungi](https://github.com/beater-studios/ligungi) 0.26 uses for rated games, and `gungijs-3.6` what the library [gungi.js](https://github.com/jwyce/gungi.js) 3.6 does.

A name stands for its column here and for nothing else. If the program it was taken from changes its rules, that is a new name with a new version. An engine lists a name because it plays these settings, not because it uses that program.

**For every ruleset:**
- Taking the enemy Marshal is always legal, and ends the game.
- An Archer jumps over towers that are no taller than its own tier, and taller ones block it on every square that the straight line to its target crosses. For its far diagonal target on the second tier, two files to the side and three ranks ahead, those are (0, 1), (1, 1), (1, 2) and (2, 2), counted as (sideways, forward).
- A Tactician may betray whenever it lands with `=` or from the hand on a tower that holds an enemy piece, whoever is on top of it before. From the hand it still lands only on empty squares and own towers, and it has already left the hand when the matching pieces are counted.
- Pieces may be dropped on every rank up to that of the player's most advanced piece that is on top of a tower. Covered pieces do not count.
- A player who places their last piece in the draft is done.
- When a player is done and the draft goes on, the other places alone, turn after turn.
- If a draft ends while a player was still placing, that player counts as done last.

### 5.3 Other rulesets

A `format` or a name that the engine does not know gets `unsupportedRules`.

In place of a name, `ruleset` may be an object with some of the settings, if the engine said `customRules`. A setting that is missing has its value of `ligungi-0.26`, so `{"betrayal": "any"}` is ligungi with that one change. An engine that cannot play one of the values answers `unsupportedRules`, with the name of the setting in `data.setting`.

New names and new settings are added to this text. What is there never changes its meaning.

### 5.4 The end of a game

Nobody can win or draw during a draft, except by `plyLimit`. After it, these are looked at in this order:

| `reason` | |
|---|---|
| `marshal-captured` | A Marshal was taken. Its owner has lost. |
| `ply-limit` | `plyLimit` is reached: a draw. |
| `mate` | The player to move has no move that keeps their Marshal safe, and it is attacked: they have lost. Taking the enemy Marshal counts as such a move. |
| `stalemate` | The same, and it is not attacked: they have lost too. |
| `repetition` | The position, that is board, hands and player to move, has occurred for the fourth time: a draw. Counting begins with the position in which the draft ends, or with the start if there is no draft. |
| `insufficient-material` | Only the two Marshals are left, both hands are empty, and the Marshals do not touch: a draw. |

With `exposeMarshal: true`, a mated player has moves by the ruleset, but the game is over all the same.

Resignation, time and agreed draws are the client's affair.

## 6. Positions

```json
{"moves": ["M*e1", "M*e9", "P*e3"]}
```

A `position` has `moves`, all moves of the game from its start, and optionally `start`, another start than the format's own. The client always sends the whole game. The engine needs nothing from earlier requests, and it knows the repetitions.

If a move is not legal, the engine answers `illegalMove`, with its place in the list, counted from 0, in `data.index`. That includes text that is no move, and any move after the end of the game.

### 6.1 Squares

Files are `a` to `i` from White's left to White's right, ranks `1` to `9` from White's side to Black's. White drafts on ranks 1 to 3, Black on 7 to 9.

### 6.2 `start`

| Field | |
|---|---|
| `board` | The ranks from 9 down to 1, with `/` between them, each from `a` to `i`. A letter is a piece, upper case for White and lower case for Black. A digit is that many empty squares in a row. A tower stands in parentheses, from bottom to top: `(pNK)`. Two digits never stand side by side, and a single piece has no parentheses. |
| `hands` | `white` and `black`, each an object from letter to number: `{"P": 2, "T": 1}`. Always upper case. Pieces that are not there are left out. |
| `turn` | `white` or `black`. |
| `drafting` | Optional. `white` and `black`: may they still place pieces in the draft? Both are given. Without `drafting` there is no draft, or it is over. |
| `firstPlayer` | Optional. Who began the draft. `white` by default. |
| `ply` | Optional. How many moves were made before, for `plyLimit`. 0 by default. |

What happened before a `start` is unknown, so it counts as the first time that the position occurs. An engine MUST answer `invalidPosition` if it cannot read a start, and MAY do so if the start could not occur in a game.

| Letter | Piece | | Letter | Piece | |
|---|---|---|---|---|---|
| `M` | Marshal | 帥 | `Y` | Spy | 忍 |
| `G` | General | 大 | `F` | Fortress | 砦 |
| `L` | Lieutenant General | 中 | `P` | Soldier | 兵 |
| `J` | Major General | 小 | `C` | Cannon | 砲 |
| `S` | Samurai | 侍 | `A` | Archer | 弓 |
| `N` | Lancer | 槍 | `K` | Musketeer | 筒 |
| `R` | Rider | 馬 | `T` | Tactician | 謀 |

### 6.3 The formats' own starts

White is the first player in all of them.

| Format | `board` | Each hand |
|---|---|---|
| `intro` | `3lmg3/1y2n2y1/p1fspsf1p/9/9/9/P1FSPSF1P/1Y2N2Y1/3GML3` | `{"J":2,"N":2,"R":2,"P":1}` |
| `beginner` | `3lmg3/1ra1n1ay1/p1fspsf1p/9/9/9/P1FSPSF1P/1YA1N1AR1/3GML3` | `{"J":2,"N":2,"R":1,"Y":1,"P":1}` |
| `intermediate`, `advanced` | `9/9/9/9/9/9/9/9/9`, both drafting | `{"M":1,"G":1,"L":1,"J":2,"S":2,"N":3,"R":2,"Y":2,"F":2,"P":4,"C":1,"A":2,"K":1,"T":1}` |

### 6.4 Moves

| Move | Written | Example |
|---|---|---|
| To an empty square | from, to | `e3e4` |
| Onto a tower, without capturing | with `=` | `e3e4=` |
| Capturing | with `x` | `e3e4x` |
| A piece from the hand, also in the draft | letter, `*`, square | `P*e3` |
| A Tactician that betrays | with `^` and the tiers of the pieces that change sides, lowest first. Tiers count from 1 at the bottom, before the Tactician lands. | `e3e4=^12`, `T*e4^1` |
| "Done", if `draftDone` is `own-turn` | `done` | `done` |
| A placement together with "done", if it is `with-placement` | with `!` | `P*e3!` |

Every move has exactly one spelling. In particular:
- `=` and `x` are never left out, and a drop onto an own tower has no `=`.
- The placement of a player's last piece in hand has no `!`: they are done in any case.

As a regular expression:

```regex
^(done|[MGLJSNRYFPCAKT]\*[a-i][1-9](\^(1|2|12))?!?|[a-i][1-9][a-i][1-9](x|=(\^(1|2|12))?)?)$
```

## 7. Scores

A score is for the player to move in the position that was searched. It has at least one of these:

| Field | |
|---|---|
| `wdl` | The chances of a win, a draw and a loss, three numbers from 0 to 1 whose sum is 1, but for rounding. |
| `cp` | An integer, for engines that count material. 100 is about one Soldier. Values of different engines cannot be compared. |
| `mate` | An integer, never 0. 3: the player to move takes the Marshal or mates within 3 moves by either side. -2: they are mated within 2. |

## 8. Options

An option has a `name`, a `type`, a `default`, and optionally a `description`.

| `type` | Value | Also |
|---|---|---|
| `boolean` | `true` or `false` | |
| `integer`, `number` | a number | optionally `min` and `max` |
| `string` | text | |
| `choice` | one of a list of texts | `choices` |

Every option, also of a type added later, has these three, and its default is a boolean, a number or a text.

`setOptions` takes `options`, an object from names to values. The engine applies all of them or none; if one is unknown or its value does not fit, it answers `invalidOption` with the name in `data.option`. During a search it answers `busy`.

An engine that has such an option SHOULD call it `threads`, `hashMb` (memory for its tables, in MiB) or `level` (playing strength).

## 9. Errors

`error` has a `code`, a `message` for people, and `data` with at least `kind` for programs. The first five codes are those of JSON-RPC.

| `code` | `data.kind` | When |
|---|---|---|
| -32700 | `parseError` | The line is no JSON. The `id` of this response is `null`. |
| -32600 | `invalidRequest` | It is JSON, but no request, or a second `initialize`. The `id` is that of the request if it has one, else `null`. |
| -32601 | `unknownMethod` | |
| -32602 | `invalidParams` | A param is missing, unknown or malformed. `data.field` names it. |
| -32603 | `engineFailure` | Something went wrong in the engine. |
| 1 | `notInitialized` | |
| 2 | `unsupportedVersion` | |
| 3 | `unsupportedRules` | `data.setting` names the setting, if it is one. |
| 4 | `invalidPosition` | |
| 5 | `illegalMove` | `data.index` and `data.move`. For a move in `only`, `index` counts in that list and `data.in` is `"only"`. |
| 6 | `gameOver` | `data.status`, as in `legalMoves`. |
| 7 | `busy` | |
| 8 | `cancelled` | |
| 9 | `unsupportedFeature` | `data.feature` names the feature or limit. |
| 10 | `invalidOption` | `data.option`. |

After any error the engine goes on as if the request had not been made.

## 10. Conformance

An engine conforms to UGI if
1. every message it sends fits `ugi.schema.json`,
2. it answers `legalMoves` for every case of `conformance/cases.json` with exactly the `result` given there, if it lists the rules of the case, or has `customRules` and plays its settings, and
3. it keeps the MUSTs above.

Each case names the rules engines that gave the same answer (`checkedWith`): ligungi's, gungi.js, Komugi's, which began as a port of gungi.js, and `reference` (`tools/reference.mjs`), which shares no code with the others but was written by someone who had read ligungi and gungi.js. The cases about `plyLimit` rest on `reference` alone.

## 11. Versions

`0.1` is a draft: any later 0.x may break it. From 1.0 on, a change of the second number only adds things, and a change of the first may break them.

## Appendix A. What is different from UCI, and why

UGI keeps the best ideas of the chess protocol UCI: the client owns the game, every request holds the whole position, and an engine is a plain program that reads and writes lines.

| UCI | UGI |
|---|---|
| `bestmove` does not say which `go` it answers. | Every response has the `id` of its request. |
| Unknown or misspelt commands are ignored. | They get an error. |
| An illegal move in `position` has no defined answer. | `illegalMove`, with its place. |
| No version, no list of features. | Both are in `initialize`. |
| `ucinewgame` tells of a new game, and `isready` has to follow. | Each search names its `game`. |
| Variants were added later by options such as `UCI_Variant`. | Rules are part of every request. |
| Text to be split at certain words, option names with spaces. | JSON with a schema. |
| `score cp`, and win, draw and loss as a later addition. | `wdl`, `cp` and `mate` from the start. |

## Appendix B. Other notations

gungi.js and ligungi write positions and moves in their own ways. UGI's squares, letters and moves are ligungi's. Three things to look out for when converting from gungi.js:

- **The letters mean other pieces.**

| | M | G | L | J | S | N | R | Y | F | P | C | A | K | T |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| gungi.js | m | g | i | j | w | n | r | s | f | d | c | a | k | t |

 So an `s` is a Spy in gungi.js and a Samurai here.
- **The last piece.** gungi.js marks every placement that ends a player's draft with 終, also that of the last piece in hand. Here that one has no `!`.
- **Squares are counted from the other corner.** gungi.js writes rank, file and tier, with rank 1 on Black's side and file 1 on White's right. Its square `(r-f)` is the file letter number `10 - f` and the rank `10 - r`: `(9-5)` is `e1`, and `(3-8)` is `b7`.

## Appendix C. Open questions

1. **The name.** "UGI" is already used for a general protocol for board games and for one for the game Gyges.
2. **Who keeps the list of rulesets,** and whether ligungi and gungi.js agree with their columns in section 5.2.
3. **Blind drafts,** in which nobody sees the other's pieces, cannot be asked for in 0.1.
