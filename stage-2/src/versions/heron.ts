/** `heron`: an epoch and `!`, then one to five numbers, then at most one suffix. */
import { NUMBER, sortable } from "./number.ts";

const HERON = new RegExp(
  `^(?:(${NUMBER})!)?(${NUMBER}(?:\\.${NUMBER}){0,4})(?:(a|b|rc|\\.post|\\.dev)(${NUMBER}))?$`,
);
const LONGEST_RELEASE = 5;
/** Oldest first; the empty text is a version without a suffix. */
const SUFFIXES = [".dev", "a", "b", "rc", "", ".post"];

export function heronKey(text: string): string | null {
  const found = HERON.exec(text);
  if (!found) return null;
  const [, epoch, release, suffix = "", suffixNumber] = found;
  const components = release!.split(".");
  let key = sortable(epoch);
  for (let i = 0; i < LONGEST_RELEASE; i++) key += sortable(components[i]);
  return key + SUFFIXES.indexOf(suffix) + sortable(suffixNumber);
}
