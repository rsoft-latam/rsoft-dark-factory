/** Reading single values out of a JSON body. Anything unexpected is `validation_failed`. */
import { Refusal } from "../domain/refusal.ts";
import { ECOSYSTEMS, packageKey, parseVersion } from "../versions/index.ts";
import type { Ecosystem, PackageKey } from "../versions/index.ts";

export type Fields = Readonly<Record<string, unknown>>;

const PACKAGE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;

export function invalid(message: string): Refusal {
  return new Refusal("validation_failed", message);
}

/** An object with all the required fields and, besides them, only optional ones. */
export function object(value: unknown, required: string[], optional: string[] = []): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalid("expected an object");
  }
  for (const name of required) {
    if (!Object.hasOwn(value, name)) throw invalid(`${name} is missing`);
  }
  for (const name of Object.keys(value)) {
    if (!required.includes(name) && !optional.includes(name)) {
      throw invalid(`${JSON.stringify(name)} is not a field here`);
    }
  }
  return value as Fields;
}

export function list<Item>(value: unknown, name: string, read: (one: unknown) => Item): Item[] {
  if (!Array.isArray(value)) throw invalid(`${name} must be a list`);
  return value.map(read);
}

export function integer(value: unknown, name: string, low: number, high = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || (value as number) < low || (value as number) > high) {
    throw invalid(`${name} must be an integer from ${low} to ${high}`);
  }
  return value as number;
}

export function day(fields: Fields): number {
  return integer(fields["day"], "day", 0);
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

export function id(value: unknown, name: string): string {
  if (!isId(value)) throw invalid(`${name} must be an id`);
  return value;
}

export function ecosystem(value: unknown): Ecosystem {
  if (!(ECOSYSTEMS as readonly unknown[]).includes(value)) {
    throw invalid(`ecosystem must be one of ${ECOSYSTEMS.join(", ")}`);
  }
  return value as Ecosystem;
}

/** The package an object names with `package` and, outside `plain`, `ecosystem`. */
export function packageOf(fields: Fields): PackageKey {
  const within = Object.hasOwn(fields, "ecosystem") ? ecosystem(fields["ecosystem"]) : "plain";
  return packageKey(within, packageName(fields["package"]));
}

export function packageName(value: unknown): string {
  if (typeof value !== "string" || !PACKAGE_NAME.test(value)) {
    throw invalid("package must be a package name");
  }
  return value;
}

export function version(value: unknown, name: string, within: Ecosystem): string {
  if (parseVersion(within, value) === null) throw invalid(`${name} must be a version of ${within}`);
  return value as string;
}

export function token(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw invalid(`${name} must be a non-empty string`);
  return value;
}

export function distinct<Item>(items: readonly Item[], name: string): readonly Item[] {
  if (new Set(items).size !== items.length) throw invalid(`${name} must not repeat`);
  return items;
}
