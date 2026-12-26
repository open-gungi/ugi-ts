// The package itself: what it is made of, and whether its README is right.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));

function read(name: string): Promise<string> {
  return readFile(join(ROOT, name), "utf8");
}

test("the files of the protocol are unchanged", async () => {
  const spec = join(ROOT, "spec");
  const lines = (await read("spec/SHA256SUMS")).trimEnd().split("\n");
  const listed = [join(spec, "SHA256SUMS")];
  for (const line of lines) {
    const [expected, name = ""] = line.split("  ");
    listed.push(join(spec, name));
    const bytes = await readFile(join(spec, name));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, name);
  }
  const entries = await readdir(spec, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  assert.deepEqual(files.sort(), listed.sort());
});

test("the generated types are what the generator makes today", async () => {
  await run(process.execPath, [join("scripts", "generate.mjs"), "--check"], { cwd: ROOT });
});

/** Everything that a module imports, also through others. */
async function importsOf(file: string, seen = new Set<string>()): Promise<Set<string>> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const code = await read(file);
  for (const [, name = ""] of code.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
    if (name.startsWith(".")) await importsOf(join(file, "..", name), seen);
    else seen.add(name);
  }
  return seen;
}

test("the core has nothing of Node, and the package no dependencies", async () => {
  const core = [...(await importsOf(join("dist", "index.js")))];
  assert.ok(core.includes(join("dist", "session.js")));
  assert.deepEqual(
    core.filter((name) => !name.startsWith("dist")),
    [],
  );

  const node = [...(await importsOf(join("dist", "node", "index.js")))];
  assert.deepEqual(node.filter((name) => !name.startsWith("dist")).sort(), [
    "node:child_process",
    "node:events",
  ]);
  assert.equal(JSON.parse(await read("package.json")).dependencies, undefined);
});

test("package.json says where the package comes from, and the links of the README work anywhere", async () => {
  const { repository, homepage, bugs, keywords } = JSON.parse(await read("package.json"));
  const address = "https://github.com/open-gungi/ugi-ts";
  assert.deepEqual(repository, { type: "git", url: `git+${address}.git` });
  assert.deepEqual([homepage, bugs], [`${address}#readme`, `${address}/issues`]);
  assert.ok(keywords.includes("gungi"));

  const links = [...(await read("README.md")).matchAll(/\]\(([^)]*)\)/g)].map(([, link]) => link ?? "");
  assert.ok(links.length > 0);
  assert.deepEqual(
    links.filter((link) => !link.startsWith("https://")),
    [],
  );
});

test("the example in the README runs, in a program with strict types", async () => {
  const [, example = ""] = /```ts\n(.*?)```/s.exec(await read("README.md")) ?? [];
  const folder = await mkdtemp(join(ROOT, "build", "readme-"));
  try {
    await writeFile(join(folder, "example.ts"), example);
    const compilerOptions = {
      target: "ES2022",
      module: "NodeNext",
      lib: ["ES2022"],
      types: ["node"],
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      skipLibCheck: false,
    };
    await writeFile(join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions }));
    const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
    await run(process.execPath, [tsc, "-p", folder]).catch(({ stdout }) => assert.fail(stdout));

    const command = [join(folder, "example.js"), process.execPath, join(ROOT, "build", "engine.js")];
    const { stdout } = await run(process.execPath, command);
    assert.deepEqual(stdout.split("\n"), [
      "Test engine is ready.",
      "1 nodes so far",
      "2 nodes so far",
      "3 nodes so far",
      "It plays M*e1.",
      "",
    ]);
  } finally {
    await rm(folder, { recursive: true });
  }
});
