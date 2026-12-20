/** `crane`: an epoch and `:`, then an upstream part, then `-` and a revision. */
import { NUMBER, sortable } from "./number.ts";

const CRANE = new RegExp(
  `^(?:(${NUMBER}):)?([0-9][0-9A-Za-z.+~]*)(?:-([0-9A-Za-z.+~]+))?$`,
);
const TOO_MANY_DIGITS = /[0-9]{10}/;
/** A run of characters that are not digits, then a run of digits. */
const RUNS = /([^0-9]*)([0-9]*)/g;

/**
 * The order of a run's characters: `~`, the end of the run, letters, `.`, `+`. These stand in
 * for those that do not sort so by themselves. Letters stay as they are, between the two groups.
 */
const TILDE = "!";
const END_OF_RUN = '"';
const DOT = "{";
const PLUS = "|";

export function craneKey(text: string): string | null {
  const found = CRANE.exec(text);
  if (!found) return null;
  const [, epoch, upstream, revision = "0"] = found;
  if (TOO_MANY_DIGITS.test(upstream!) || TOO_MANY_DIGITS.test(revision)) return null;
  return sortable(epoch) + partKey(upstream!) + partKey(revision);
}

/** Only the first run of a part can be empty, so the mark that ends the key cannot meet one. */
function partKey(part: string): string {
  let key = "";
  for (const [both, others, digits] of part.matchAll(RUNS)) {
    if (both === "") break;
    const run = others!.replaceAll("~", TILDE).replaceAll(".", DOT).replaceAll("+", PLUS);
    key += run + END_OF_RUN + sortable(digits);
  }
  return key + END_OF_RUN;
}
