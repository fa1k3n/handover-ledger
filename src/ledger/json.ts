// The one way howl reads JSON it did not write: a line of a ledger, a file of the inbox, the body of a request.
// @code_class evidence
import { LedgerError } from "./errors.ts";

/**
 * The deepest nesting of arrays and objects that is read: 128, each array and object inside another counting one. A
 * ledger line is at most this deep, so an event, which stands one level down in its line, is at most one less.
 *
 * For the Rust twin: serde_json's default limit lets in 127, not 128, so Rust counts the nesting itself, outside
 * strings and not after a `\`, as `checkDepth` does (or turns serde_json's limit off and counts).
 */
export const MAX_DEPTH = 128;

/** What was given is not JSON, or is nested too deep. The message says which, as `the line is <message>`. */
export class NotJson extends LedgerError {}

/** Throws NotJson, `not JSON: nested more than <limit> deep`, when the text is nested deeper than `limit`. The text is not parsed. */
export function checkDepth(text: string, limit: number = MAX_DEPTH): void {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > limit) throw new NotJson(`not JSON: nested more than ${MAX_DEPTH} deep`);
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
}

/** The check on an event in its fixed form: its line holds it one level down, so it is at most 127 deep. */
export function checkEventDepth(fixed: Buffer | string): void {
  checkDepth(fixed.toString("utf8"), MAX_DEPTH - 1);
}

/** A string or key of the text holds a lone surrogate: JSON.parse reads it, but no fixed form can hold it. */
export class LoneSurrogate extends LedgerError {}

/**
 * Parses JSON, after counting how deep it is nested. Throws NotJson: `not JSON`, or `not JSON: nested more than 128
 * deep`. A member named twice in one object is NotJson `not JSON: the member <name> is named twice` (#209), for
 * JSON.parse keeps only the last value of the two, while the bytes hold both. Then what has no fixed form is refused
 * too, with the words of the Rust twin (#140): a number beyond a double, which JSON.parse makes Infinity, is NotJson
 * `not JSON`; then a lone surrogate in a string or a key is LoneSurrogate. The repeat is named before the number
 * (209.review.q1).
 */
export function parseJson(text: string): unknown {
  checkDepth(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new NotJson("not JSON");
  }
  const repeated = repeatedMember(text);
  if (repeated !== undefined) throw new NotJson(repeated);
  const found = { infinite: false, lone: false };
  look(value, found);
  if (found.infinite) throw new NotJson("not JSON");
  if (found.lone) throw new LoneSurrogate("a string with a lone surrogate has no fixed form");
  return value;
}

/** How many characters of a repeated name a fault shows. */
const SHOWN = 64;

/**
 * The words of the first member named twice in one object of a text JSON.parse reads, `not JSON: the member <name> is
 * named twice`, or undefined when no member is. The first is the one whose second use comes first in the text (#209). Two
 * names are the same once their escapes are read. The text must be JSON: it is not read again here.
 */
export function repeatedMember(text: string): string | undefined {
  // One set of names for each object open at this point of the text, null for an array.
  const open: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x7b) open.push(new Set());
    else if (c === 0x5b) open.push(null);
    else if (c === 0x7d || c === 0x5d) open.pop();
    else if (c === 0x22) {
      const start = i;
      for (i++; text.charCodeAt(i) !== 0x22; i++) if (text.charCodeAt(i) === 0x5c) i++;
      // A string is a name when a `:` follows it.
      let next = i + 1;
      while (/[ \t\n\r]/.test(text[next] ?? "")) next++;
      const names = open.at(-1);
      if (text[next] !== ":" || !names) continue;
      const name = JSON.parse(text.slice(start, i + 1)) as string;
      if (names.has(name)) return `not JSON: the member ${quoted(name)} is named twice`;
      names.add(name);
    }
  }
  return undefined;
}

/**
 * A name from a text, as a fault shows it: as #200's reasons show a name (`shown` in schema.ts), but always quoted.
 * Quoted as JSON writes a text, cut at 64 characters with `…`, and every character of the general categories Cc, Cf,
 * Zl and Zp written as `\uXXXX`, one beyond the first plane as its two units; \b, \f, \n, \r and \t as JSON writes them.
 */
function quoted(name: string): string {
  const chars = [...name];
  const text = chars.slice(0, SHOWN).join("") + (chars.length > SHOWN ? "…" : "");
  return JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
    Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""),
  );
}

/** Notes whether a value read by JSON.parse holds a number that is not finite, or a string or key with a lone surrogate. */
function look(value: unknown, found: { infinite: boolean; lone: boolean }): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) found.infinite = true;
  } else if (typeof value === "string") {
    if (!value.isWellFormed()) found.lone = true;
  } else if (Array.isArray(value)) {
    for (const item of value) look(item, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, member] of Object.entries(value)) {
      if (!key.isWellFormed()) found.lone = true;
      look(member, found);
    }
  }
}
