# Changelog

## 0.1.0, unreleased

The first version, for the draft 0.1 of the Universal Gungi Interface.

### Since it became public

2026-12-26, after the four client libraries had been compared with each other:

- `search.use(...)` and `await using` stop a search when its block is left.
- `close()` gives the name of the signal that ended the engine, and `SessionError` has it as `signal`. `null` now
  says only that the library had to kill it, or that it is no program.
- No more than 16 MiB of progress wait for one search, however much the engine sends.
- A message with half of a surrogate pair, or with more than 100 levels, ends the session if it comes from the
  engine, unless that is a web worker, and is refused if it comes from the program.
- When the engine has ended, what it wrote before is read for one second more, not two, if another program holds
  its pipes.
- The README says what becomes of an error that `onStderr` throws, and of a search that the program leaves.
- The error of a broken session quotes what was read as it was read.
- The README no longer recommends `cmd.exe /c` for batch files on Windows.
- `package.json` says where the package comes from.
