/** What the ecosystems have in common: numbers of at most nine digits. */

/** Source of a regular expression for a number: no leading zero, at most nine digits. */
export const NUMBER = "(?:0|[1-9][0-9]{0,8})";

/** The digits at a fixed width, so that numbers sort as texts do. An absent number is 0. */
export function sortable(digits: string | undefined): string {
  return String(Number(digits ?? 0)).padStart(9, "0");
}
