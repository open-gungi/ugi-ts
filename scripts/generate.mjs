// Makes src/generated/types.ts from spec/ugi.types.schema.json, in the current folder.
// With --check it only compares, and fails if the file is not what it would write.
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { compileFromFile } from "json-schema-to-typescript";

const FILE = "src/generated/types.ts";

const types = await compileFromFile("spec/ugi.types.schema.json", {
  additionalProperties: false,
  bannerComment:
    "// Made by `npm run generate` (or `nix run .#generate`) from spec/ugi.types.schema.json. Do not edit.",
});

if (!process.argv.includes("--check")) {
  await writeFile(FILE, types);
} else if ((await readFile(FILE, "utf8")) !== types) {
  console.error(`${FILE} is out of date: run \`npm run generate\``);
  process.exitCode = 1;
}
