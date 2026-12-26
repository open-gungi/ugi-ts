import { readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";

export function readSpec(name: string): string {
  return readFileSync(new URL(`../spec/${name}`, import.meta.url), "utf8");
}

const ajv = new Ajv2020({ strict: false });
ajv.addSchema(JSON.parse(readSpec("ugi.schema.json")), "ugi");

/** The validator of the protocol's own schema for one of its definitions. */
export function schemaOf(definition: string): ValidateFunction {
  return ajv.compile({ $ref: `ugi#/$defs/${definition}` });
}

/** The same for the params of a request or of `progress`, which stand inside the definition of the message. */
export function schemaOfParams(message: string): ValidateFunction {
  return ajv.compile({ $ref: `ugi#/$defs/${message}/properties/params` });
}
