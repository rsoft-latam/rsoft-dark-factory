/** `plain`: MAJOR.MINOR.PATCH, compared component by component. */
import { NUMBER, sortable } from "./number.ts";

const PLAIN = new RegExp(`^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})$`);

export function plainKey(text: string): string | null {
  const found = PLAIN.exec(text);
  return found && found.slice(1).map(sortable).join("");
}
