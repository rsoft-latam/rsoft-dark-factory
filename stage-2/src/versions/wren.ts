/** `wren`: MAJOR.MINOR.PATCH, then `-` and a pre-release, then `+` and build metadata. */
import { NUMBER, sortable } from "./number.ts";

const IDENTIFIERS = "[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*";
const WREN = new RegExp(
  `^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${IDENTIFIERS}))?(?:\\+${IDENTIFIERS})?$`,
);
const ONLY_DIGITS = /^[0-9]+$/;
const IS_NUMBER = new RegExp(`^${NUMBER}$`);

/** Sorts before every character of an identifier, so a shorter identifier sorts first. */
const END_OF_IDENTIFIER = " ";

export function wrenKey(text: string): string | null {
  const found = WREN.exec(text);
  if (!found) return null;
  const release = found.slice(1, 4).map(sortable).join("");
  const preRelease = found[4];
  if (preRelease === undefined) return `${release}1`;

  let key = `${release}0`;
  for (const identifier of preRelease.split(".")) {
    if (!ONLY_DIGITS.test(identifier)) key += `0${identifier}${END_OF_IDENTIFIER}`;
    else if (IS_NUMBER.test(identifier)) key += `1${sortable(identifier)}`;
    else return null;
  }
  return key;
}
