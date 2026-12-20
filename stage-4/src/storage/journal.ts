/**
 * The file that outlives the process. Its first line is the state at the last reset, import or
 * creation, and every further line is one entry, written before the request is answered. A line
 * counts only with its newline, so a write cut short by a kill is as if it never happened.
 * The name has the stage in it: entries of an earlier stage mean something else.
 */
import {
  closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

const NEWLINE = 0x0a;

export class Journal {
  readonly #path: string;
  #file: number | null = null;
  #length = 0;
  /** Where the last line begins. */
  #lastStart = 0;

  constructor(folder: string) {
    mkdirSync(folder, { recursive: true });
    this.#path = join(folder, "journal-4.ndjson");
  }

  /**
   * The complete lines, oldest first; none for a new journal. Later lines go after them. The
   * journal can be opened again to read what it holds now.
   */
  *open(): Generator<{ text: string; isFirst: boolean; isLast: boolean }> {
    this.close();
    if (!existsSync(this.#path)) return;
    const content = readFileSync(this.#path);
    this.#length = content.lastIndexOf(NEWLINE) + 1;
    this.#file = openSync(this.#path, "a");
    ftruncateSync(this.#file, this.#length);
    for (let start = 0; start < this.#length; ) {
      const end = content.indexOf(NEWLINE, start);
      this.#lastStart = start;
      const isLast = end + 1 === this.#length;
      yield { text: content.toString("utf8", start, end), isFirst: start === 0, isLast };
      start = end + 1;
    }
  }

  /** Adds an entry. When this returns, the entry survives the process. */
  append(entry: object): void {
    if (this.#file === null) throw new Error("the journal has no first line yet");
    const line = Buffer.from(`${JSON.stringify(entry)}\n`);
    try {
      writeFully(this.#file, line);
    } catch (error) {
      ftruncateSync(this.#file, this.#length);
      throw error;
    }
    this.#lastStart = this.#length;
    this.#length += line.length;
  }

  /** Takes the last entry out again, for a request that could not be carried out. */
  dropLast(): void {
    if (this.#file === null || this.#lastStart === 0) throw new Error("there is no entry to drop");
    ftruncateSync(this.#file, this.#lastStart);
    this.#length = this.#lastStart;
    this.#lastStart = 0;
  }

  /** Starts over from a state document. Either all of it happens or nothing. */
  replace(document: string): void {
    const draft = `${this.#path}.new`;
    const file = openSync(draft, "w");
    const line = Buffer.from(`${document}\n`);
    try {
      writeFully(file, line);
      fsyncSync(file);
      renameSync(draft, this.#path);
    } catch (error) {
      closeSync(file);
      throw error;
    }
    if (this.#file !== null) closeSync(this.#file);
    this.#file = file;
    this.#length = line.length;
    this.#lastStart = 0;
  }

  close(): void {
    if (this.#file !== null) closeSync(this.#file);
    this.#file = null;
  }
}

function writeFully(file: number, bytes: Buffer): void {
  for (let done = 0; done < bytes.length; ) done += writeSync(file, bytes, done);
}
