// #209: a member named twice in one object of a ledger line is a fault of the line, in both versions with the same
// words, so that what a reader shows of the raw line and what howl checks are always the same value. The writer, the
// server's POSTs and `howl emit --data` refuse such a text; the activity file reads it as before.
// Under HOWL_COMPARE, `howl verify` runs through both versions, which must give the same bytes.
// @code_class tests
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSignatures, issueKey, readKey, revokeKey, signEvent } from "../src/keys/keys.ts";
import { eventHash, fixedForm } from "../src/ledger/fixed.ts";
import { NotJson, parseJson } from "../src/ledger/json.ts";
import { openLedger, type LedgerEvent } from "../src/ledger/ledger.ts";
import { activityBeside, activityLines, ledgerLines, readAll, readWhole, Tail } from "../src/read/reader.ts";
import { startServer } from "../src/serve/server.ts";
import { runAsync, VERSIONS, bin, type Version } from "./binary.ts";
import { event, folder, howl, PROJECT, rawLines, workspace, writeLines, type Workspace } from "./helpers.ts";
import { activityEvents, writeStory } from "./story.ts";
import { claim, send, until, up } from "./up-helpers.ts";

/** The words of a repeated member, as `<what> is not JSON: …` ends. */
const twice = (shown: string) => `the member ${shown} is named twice`;
/** The fault of a ledger line with a repeated member (209.1). */
const lineFault = (shown: string) => `the line is not JSON: ${twice(shown)}`;

const sha = (text: string) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const SIGNED = fixture("ledger-signed.jsonl");
const FIRST = readFileSync(SIGNED, "utf8").split("\n")[0]!;

/** A ledger of the signed fixture's first line and `line` as line 2. */
function ledgerOf(line: string): string {
  const path = join(folder(), "ledger.jsonl");
  writeFileSync(path, `${FIRST}\n${line}\n`);
  return path;
}

/** The text of an event with `members` written first in it, as they stand. */
const eventWith = (members: string, base: LedgerEvent = event()) => `{${members},${fixedForm(base).toString("utf8").slice(1)}`;

/** A line after the first line, of `eventText`, with prev and hash as they are read today. */
const lineOf = (eventText: string) => `{"prev":"${sha(FIRST)}","hash":"${eventHash(JSON.parse(eventText) as LedgerEvent)}","event":${eventText}}`;

/** What `howl verify` prints of a ledger that fails at line `n`, after the lines before it. */
const failedAt = (path: string, n: number, faults: string) => `${path}\nline ${n}: ${faults}\nfailed at line ${n}, after ${n - 1} ${n - 1 === 1 ? "line" : "lines"} that hold\n`;

// --- 209.1, 209.2: howl verify ----------------------------------------------------------------------------------------

// The signed fixture with line 3, a signed claim, given a repeated member in one object; the value read last is the
// one there today, so each line holds today, read as JSON.parse and serde read it (test/fixtures/repeated-member).
const PLACES: [string, string][] = [
  ["at the top of the line (prev)", "top"],
  ["in the event (id)", "event"],
  ["in sig (key, first another key, then the right one)", "sig"],
  ["in data (source)", "data"],
];
const NAMED: Record<string, string> = { top: '"prev"', event: '"id"', sig: '"key"', data: '"source"' };

for (const [what, file] of PLACES) {
  test(`R209.1: howl verify names a member repeated ${what} as a fault of its line, and fails at that line`, () => {
    const path = fixture(`repeated-member/${file}.jsonl`);
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout, failedAt(path, 3, lineFault(NAMED[file]!)));
  });
}

test("R209.2: howl verify gives the same bytes in both versions for a member repeated in sig, in data and at the top of the line", { skip: process.env.HOWL_BIN && process.env.HOWL_COMPARE ? false : "HOWL_BIN and HOWL_COMPARE are not set" }, () => {
  // howl() runs verify through the Rust and the TypeScript and fails when their status or bytes differ.
  for (const file of ["sig", "data", "top"]) {
    const path = fixture(`repeated-member/${file}.jsonl`);
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.stdout, failedAt(path, 3, lineFault(NAMED[file]!)), file);
  }
});

test("R209.1: a member repeated at any depth of data, also in an object inside an array, is a fault of the line", () => {
  for (const [members, shown] of [
    ['"data":{"a":{"b":{"c":1,"c":2}}}', '"c"'],
    ['"data":{"list":[1,{"z":1,"z":2}]}', '"z"'],
    ['"data":{"a":{"b":[[{"deep":true,"deep":true}]]}}', '"deep"'],
  ] as const) {
    const path = ledgerOf(lineOf(eventWith(members)));
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.status, 1, members);
    assert.equal(r.stdout, failedAt(path, 2, lineFault(shown)), members);
  }
});

/** Repeated names, as written in the text, and how a fault shows the name (209.q1). */
const SHOWN: [string, string, string][] = [
  ["the same once an escape is read", '"\\u0061":1,"a":2', '"a"'],
  ["the same once a solidus escape is read", '"\\/":1,"/":2', '"/"'],
  ["with a quote in it", '"a\\"b":1,"a\\"b":2', '"a\\"b"'],
  ["with an escape character (Cc)", '"\\u001b[2J":1,"\\u001b[2J":2', '"\\u001b[2J"'],
  ["with a zero width space written as it is (Cf)", '"a​b":1,"a​b":2', '"a\\u200bb"'],
  ["with a zero width space written once as it is and once escaped", '"a​b":1,"a\\u200bb":2', '"a\\u200bb"'],
  ["with a byte order mark (Cf)", '"﻿x":1,"﻿x":2', '"\\ufeffx"'],
  ["with a line separator (Zl)", '"\\u2028":1,"\\u2028":2', '"\\u2028"'],
  ["with a paragraph separator (Zp)", '" ":1," ":2', '"\\u2029"'],
  ["with a character of Cf beyond the first plane, as its two units", '"\u{1D173}":1,"\u{1D173}":2', '"\\ud834\\udd73"'],
  ["of 64 characters, whole", `"${"x".repeat(64)}":1,"${"x".repeat(64)}":2`, `"${"x".repeat(64)}"`],
];

for (const [what, members, shown] of SHOWN) {
  test(`R209.1: howl verify shows a repeated name ${what}: ${shown}`, () => {
    const path = ledgerOf(lineOf(eventWith(members)));
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout, failedAt(path, 2, lineFault(shown)));
  });
}

/**
 * Repeated names that hold \b, \f, \n, \r or \t, written in the text short or as \uXXXX, and how a fault shows the
 * name: as JSON writes it, not as \uXXXX (209.tester.q2).
 */
const SHORT: [string, string, string][] = [
  ["a backspace", "\\b", "\\u0008"],
  ["a form feed", "\\f", "\\u000c"],
  ["a line feed", "\\n", "\\u000a"],
  ["a carriage return", "\\r", "\\u000d"],
  ["a tab", "\\t", "\\u0009"],
];

for (const [what, short, long] of SHORT) {
  for (const [written, members] of [
    ["written short", `"a${short}b":1,"a${short}b":2`],
    ["written as \\uXXXX", `"a${long}b":1,"a${long}b":2`],
    ["written once as \\uXXXX, then short", `"a${long}b":1,"a${short}b":2`],
  ] as const) {
    test(`R209.1: howl verify shows a repeated name with ${what} ${written} as JSON writes it: "a${short}b"`, () => {
      const path = ledgerOf(lineOf(eventWith(members)));
      const r = howl(["verify", "--ledger", path]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.equal(r.stdout, failedAt(path, 2, lineFault(`"a${short}b"`)));
    });
  }
}

test("R209.1: howl verify shows a repeated name with all five short escapes and another Cc, each as JSON writes it", () => {
  const name = "\\b\\f\\n\\r\\t\\u0001";
  const path = ledgerOf(lineOf(eventWith(`"${name}":1,"\\u0008\\u000c\\u000a\\u000d\\u0009\\u0001":2`)));
  const r = howl(["verify", "--ledger", path]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stdout, failedAt(path, 2, lineFault(`"${name}"`)));
});

test("R209.1: howl verify cuts a repeated name of 200 characters at 64, with …", () => {
  const name = "x".repeat(200);
  const path = ledgerOf(lineOf(eventWith(`"${name}":1,"${name}":2`)));
  const r = howl(["verify", "--ledger", path]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const said = r.stdout.split("\n")[1]!;
  assert.ok(said.startsWith(`line 2: the line is not JSON: the member "${"x".repeat(64)}`), said);
  assert.ok(!said.includes("x".repeat(65)), said);
  assert.ok(said.includes("…"), said);
  assert.ok(said.endsWith(" is named twice"), said);
  assert.equal(r.stdout.split("\n")[2], "failed at line 2, after 1 line that hold");
});

test("R209.1: names that differ only in case are not a repeat", () => {
  const path = ledgerOf(lineOf(eventWith('"data":{"a":1,"A":2}')));
  const r = howl(["verify", "--ledger", path]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

/** Texts that name more than one member twice, or one member three times, and the member a fault names (209.q7). */
const FIRST_REPEAT: [string, string, string][] = [
  ["two members repeated, the second's repeat first", '"data":{"a":1,"b":1,"b":2,"a":2}', '"b"'],
  ["two members repeated, the first's repeat first", '"data":{"a":1,"a":2,"b":1,"b":2}', '"a"'],
  ["one member three times", '"data":{"a":1,"a":2,"a":3}', '"a"'],
  ["a repeat deeper in, whose second use comes first", '"data":{"a":1,"x":{"b":1,"b":2},"a":2}', '"b"'],
  ["a repeat deeper in, whose second use comes later", '"data":{"a":1,"a":2,"x":{"b":1,"b":2}}', '"a"'],
];

for (const [what, members, shown] of FIRST_REPEAT) {
  test(`R209.17: howl verify names the first repeat met in the text: ${what}`, () => {
    const path = ledgerOf(lineOf(eventWith(members)));
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.stdout, failedAt(path, 2, lineFault(shown)));
  });
}

test("R209.17: howl verify names the first repeat met in the line, across the line and its event", () => {
  const e = fixedForm(event({ data: { b: 1 } })).toString("utf8").replace('"data":{"b":1}', '"data":{"b":1,"b":2}');
  const hash = eventHash(JSON.parse(e) as LedgerEvent);
  const prev = sha(FIRST);
  for (const [line, shown] of [
    [`{"prev":"${prev}","hash":"${hash}","event":${e},"prev":"${prev}"}`, '"b"'],
    [`{"prev":"${prev}","prev":"${prev}","hash":"${hash}","event":${e}}`, '"prev"'],
  ] as const) {
    const path = ledgerOf(line);
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.stdout, failedAt(path, 2, lineFault(shown)), line);
  }
});

// --- 209.6: without the repeat -----------------------------------------------------------------------------------------

test("R209.6: the same events without the repeat: howl verify gives no fault, as today", () => {
  const signed = howl(["verify", "--ledger", SIGNED]);
  assert.equal(signed.status, 0, signed.stdout + signed.stderr);
  assert.match(signed.stdout, /\nok: 5 lines checked, head [0-9a-f]{64}\n/);
  assert.doesNotMatch(signed.stdout, /\nline \d+: /);
  for (const data of [{ a: { b: { c: 2 } } }, { list: [1, { z: 2 }] }, { a: 1, b: 2 }]) {
    const path = ledgerOf(lineOf(fixedForm(event({ data })).toString("utf8")));
    const r = howl(["verify", "--ledger", path]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /\nline \d+: /);
  }
});

// --- 209.3: the reader -----------------------------------------------------------------------------------------------

/** The line of the story that the tests change: a claimed session.started with an actor and a branch. */
const DAMAGED = 5;

/** A copy of the story's ledger with `change` made to the text of line `n`, the chain made again after it. */
function changed(change: (raw: string) => string, n = DAMAGED, base = writeStory()): string {
  const raws = rawLines(base);
  const before = raws[n - 1]!;
  raws[n - 1] = change(before);
  assert.notEqual(raws[n - 1], before, "the change took");
  for (let i = n; i < raws.length; i++) {
    const old = (JSON.parse(raws[i]!) as { prev: string }).prev;
    raws[i] = raws[i]!.replace(`"prev":"${old}"`, `"prev":"${sha(raws[i - 1]!)}"`);
  }
  const ledger = join(folder(), "ledger.jsonl");
  writeLines(ledger, raws);
  return ledger;
}

/** Each place in line 5 of the story a member is repeated, with the same value, and the name the fault shows. */
const IN_LINE: [string, (raw: string) => string, string][] = [
  ["at the top of the line", (raw) => raw.replace(/^\{"prev":("[0-9a-f]{64}"),/, '{"prev":$1,"prev":$1,'), '"prev"'],
  ["in the event", (raw) => raw.replace(/"event":\{/, '"event":{"type":"session.started",'), '"type"'],
  ["in data", (raw) => raw.replace(/"data":\{/, '"data":{"source":"startup",'), '"source"'],
  ["in the actor, deeper in", (raw) => raw.replace(/"actor":\{/, '"actor":{"kind":"agent",'), '"kind"'],
  ["with a zero width space in its name", (raw) => raw.replace(/"data":\{/, '"data":{"a​b":1,"a\\u200bb":2,'), '"a\\u200bb"'],
  ["with a line feed and a tab in its name", (raw) => raw.replace(/"data":\{/, '"data":{"a\\u000ab\\u0009":1,"a\\nb\\t":2,'), '"a\\nb\\t"'],
];

for (const [where, change, shown] of IN_LINE) {
  test(`R209.3: the reader leaves out a line with a member repeated ${where}, names it with the words of 209.1, and the lines after it keep their numbers`, () => {
    const base = writeStory();
    const ledger = changed(change, DAMAGED, base);
    const whole = readWhole(ledger);
    assert.deepEqual(
      whole.faulty.map((f) => ({ line: f.line, reason: f.reason })),
      [{ line: DAMAGED, reason: lineFault(shown) }],
    );
    const good = readWhole(base).lines;
    assert.deepEqual(
      whole.lines.map((r) => r.n),
      good.map((r) => r.n).filter((n) => n !== DAMAGED),
    );
    for (const r of whole.lines) assert.deepEqual(r.event, good.find((g) => g.n === r.n)!.event, `line ${r.n}`);
    assert.equal(whole.bytes.length, rawLines(ledger).length);
    assert.ok(!ledgerLines(ledger).some((r) => r.n === DAMAGED));
    assert.ok(!readAll(ledger).some((r) => r.n === DAMAGED));
    const tail = new Tail(ledger, "ledger");
    assert.ok(!tail.read().some((r) => r.n === DAMAGED));
    assert.deepEqual(
      tail.faulty.map((f) => ({ line: f.line, reason: f.reason })),
      [{ line: DAMAGED, reason: lineFault(shown) }],
    );
  });
}

test("R209.3: the reader leaves out each line of the fixtures with a repeat in sig, data, the event and at the top", () => {
  for (const [, file] of PLACES) {
    const whole = readWhole(fixture(`repeated-member/${file}.jsonl`));
    assert.deepEqual(
      whole.faulty.map((f) => ({ line: f.line, reason: f.reason })),
      [{ line: 3, reason: lineFault(NAMED[file]!) }],
      file,
    );
    assert.deepEqual(
      whole.lines.map((r) => r.n),
      [1, 2, 4, 5],
      file,
    );
  }
});

for (const [what, members, shown] of FIRST_REPEAT) {
  test(`R209.17: the reader names the first repeat met in the text: ${what}`, () => {
    const ledger = changed((raw) => raw.replace(/"event":\{/, `"event":{${members},`));
    assert.deepEqual(
      readWhole(ledger).faulty.map((f) => ({ line: f.line, reason: f.reason })),
      [{ line: DAMAGED, reason: lineFault(shown) }],
    );
  });
}

// --- 209.4, 209.7: the server ----------------------------------------------------------------------------------------

/** A built page of its own, so the tests need no build. */
function page(): string {
  const dir = folder();
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>dashboard</title>");
  return dir;
}

async function withServer(options: { ledger?: string; home?: string }, run: (url: string) => Promise<void>) {
  const server = await startServer({ ...options, port: 0, root: page() });
  try {
    await run(server.url);
  } finally {
    await server.close();
  }
}

interface Faulty {
  line: number;
  reason: string;
}

async function get<T = Record<string, unknown>>(url: string, path: string): Promise<{ status: number; body: T & { faulty?: Faulty[]; error?: string } }> {
  const res = await fetch(`${url}${path}`);
  return { status: res.status, body: JSON.parse(await res.text()) };
}

interface Listed {
  n: number;
  event: LedgerEvent;
}

const ANSWERS = ["/api/events", "/api/line?line=3", "/api/agents", "/api/overview"];

for (const [where, change, shown] of IN_LINE.slice(0, 3)) {
  test(`R209.4: the server leaves out a line with a member repeated ${where}, and names it among the faulty lines of its answers with the words of 209.3`, async () => {
    const base = writeStory();
    const ledger = changed(change, DAMAGED, base);
    await withServer({ ledger: base }, async (url) => {
      const before = (await get<{ events: Listed[] }>(url, "/api/events")).body.events;
      await withServer({ ledger }, async (url2) => {
        const events = await get<{ events: Listed[] }>(url2, "/api/events");
        assert.equal(events.status, 200, events.body.error);
        assert.deepEqual(
          events.body.events.map((i) => i.n),
          before.map((i) => i.n).filter((n) => n !== DAMAGED),
        );
        for (const item of events.body.events) assert.deepEqual(item.event, before.find((b) => b.n === item.n)!.event, `line ${item.n}`);
        for (const path of ANSWERS) {
          const a = await get(url2, path);
          assert.equal(a.status, 200, path);
          assert.deepEqual(
            a.body.faulty?.map((f) => ({ line: f.line, reason: f.reason })),
            [{ line: DAMAGED, reason: lineFault(shown) }],
            path,
          );
        }
        const one = await get(url2, `/api/line?line=${DAMAGED}`);
        assert.equal(one.status, 404);
        assert.ok((one.body.error ?? "").includes(lineFault(shown)), one.body.error);
      });
    });
  });
}

test("R209.4: the server leaves out the line of the fixture with a repeat in sig, and names it", async () => {
  await withServer({ ledger: fixture("repeated-member/sig.jsonl") }, async (url) => {
    const events = await get<{ events: Listed[] }>(url, "/api/events");
    assert.equal(events.status, 200, events.body.error);
    assert.ok(!events.body.events.some((i) => i.n === 3));
    assert.deepEqual(
      events.body.faulty?.map((f) => ({ line: f.line, reason: f.reason })),
      [{ line: 3, reason: lineFault('"key"') }],
    );
  });
});

test("R209.7: the same events without the repeat: the reader and the server leave nothing out and name no faulty line, as today", async () => {
  for (const ledger of [writeStory(), SIGNED]) {
    const whole = readWhole(ledger);
    assert.deepEqual(whole.faulty, []);
    assert.equal(whole.lines.length, rawLines(ledger).length);
    await withServer({ ledger }, async (url) => {
      for (const path of ANSWERS) {
        const a = await get(url, path);
        assert.equal(a.status, 200, path);
        assert.equal("faulty" in a.body, false, path);
      }
    });
  }
});

// --- 209.11: a line left out still counts for the keys ---------------------------------------------------------------

/** A key issued (line 2), a claim signed in time (3), the key revoked (4), a claim signed after the revocation (5). */
function revoked(): string {
  const dir = folder();
  const places = { configDir: join(dir, "config"), keysDir: join(dir, "keys") };
  const issued = issueKey(PROJECT, { actor: "agent-1", hours: 24 }, places, new Date("2026-01-02T00:00:00Z"));
  const key = readKey(issued.file);
  const claimAt = (time: string) => signEvent(event({ type: "session.started", source: { adapter: "test", kind: "claimed" }, actor: { kind: "agent", id: "agent-1" }, time }), key);
  const ledger = join(dir, "ledger.jsonl");
  const w = openLedger(ledger, { project: PROJECT });
  w.append(issued.event);
  w.append(claimAt("2026-01-02T01:00:00Z"));
  w.append(revokeKey(PROJECT, issued.keyId, places, new Date("2026-01-02T02:00:00Z")));
  w.append(claimAt("2026-01-02T03:00:00Z"));
  w.close();
  return ledger;
}

const OTHER_KEY = "f".repeat(64);

test("R209.11: a revocation with a repeated member is left out, still given to the check of signatures, and revokes as it is read today", async () => {
  // data.key is first another key, then the revoked one: read as today, the last value, the key is revoked.
  const ledger = changed((raw) => raw.replace(/"data":\{/, `"data":{"key":"${OTHER_KEY}",`), 4, revoked());
  const whole = readWhole(ledger);
  assert.deepEqual(
    whole.faulty.map((f) => ({ line: f.line, reason: f.reason })),
    [{ line: 4, reason: lineFault('"key"') }],
  );
  assert.ok(!whole.lines.some((r) => r.n === 4), "left out of the lines");
  assert.deepEqual(
    whole.parsed.filter((p) => p.left === true).map((p) => p.n),
    [4],
    "given to the check as a line left out",
  );
  const check = checkSignatures(whole.parsed);
  assert.match(check.faults.find((f) => f.line === 5)?.reason ?? "", /signed after the key was revoked/);
  await withServer({ ledger }, async (url) => {
    const events = await get<{ events: (Listed & { signed?: { ok: boolean; reason?: string } })[] }>(url, "/api/events");
    assert.equal(events.status, 200, events.body.error);
    assert.equal(events.body.events.find((i) => i.n === 3)!.signed?.ok, true, "the claim before it holds");
    const later = events.body.events.find((i) => i.n === 5)!;
    assert.equal(later.signed?.ok, false, "the claim after it is signed after the key was revoked");
    assert.match(later.signed?.reason ?? "", /revoked/);
  });
});

test("R209.11: a key's issue with a repeated member is left out, and still has its effect: the claim signed with the key holds", async () => {
  const ledger = changed((raw) => raw.replace(/"data":\{/, '"data":{"actor":"agent-1",'), 2, revoked());
  const whole = readWhole(ledger);
  assert.deepEqual(
    whole.faulty.map((f) => ({ line: f.line, reason: f.reason })),
    [{ line: 2, reason: lineFault('"actor"') }],
  );
  assert.deepEqual(
    whole.parsed.filter((p) => p.left === true).map((p) => p.n),
    [2],
  );
  await withServer({ ledger }, async (url) => {
    const events = await get<{ events: (Listed & { signed?: { ok: boolean } })[] }>(url, "/api/events");
    assert.equal(events.body.events.find((i) => i.n === 3)!.signed?.ok, true, "the key's issue still counts");
    assert.equal(events.body.events.find((i) => i.n === 5)!.signed?.ok, false);
  });
});

// --- 209.12: the activity file ---------------------------------------------------------------------------------------

test("R209.12: a line of the activity file that names a member twice is read as today: it is not left out", () => {
  const ledger = writeStory();
  const text = JSON.stringify({ ...activityEvents()[0]!, id: "tool-repeated" });
  appendFileSync(activityBeside(ledger), `${text.replace(/^\{/, '{"id":"tool-repeated",')}\n`);
  const found = activityLines(ledger);
  assert.equal(found.length, activityEvents().length + 1);
  assert.ok(found.some((r) => r.event.id === "tool-repeated"));
});

// --- 209.5: the writer, through the inbox ----------------------------------------------------------------------------

function ingested(text: string): { ws: Workspace; reason: string | null; ledger: string[] } {
  const ws = workspace();
  mkdirSync(ws.inbox, { recursive: true });
  writeFileSync(join(ws.inbox, "0001.json"), text);
  const r = howl(["ingest"], { cwd: ws.root, env: ws.env });
  assert.equal(r.status, 0, r.stderr);
  const file = join(ws.inbox, "rejected", "0001.json.reason");
  return { ws, reason: existsSync(file) ? readFileSync(file, "utf8").trim() : null, ledger: existsSync(ws.ledger) ? rawLines(ws.ledger) : [] };
}

test("R209.5: howl ingest refuses an inbox file that names a member twice, with its reason in the rejected files, and writes nothing to the ledger", () => {
  for (const [members, shown] of [
    ['"task":"1"', '"task"'],
    ['"data":{"a":{"b":1,"b":1}}', '"b"'],
    ['"source":{"adapter":"test","kind":"observed"}', '"source"'],
  ] as const) {
    const done = ingested(eventWith(members));
    assert.equal(done.reason, `the file is not JSON: ${twice(shown)}`, members);
    assert.ok(done.ledger.length <= 1, `${members}: nothing but the first line`);
  }
});

test("R209.5: the same inbox file without the repeat is written, as today", () => {
  const done = ingested(fixedForm(event({ data: { a: { b: 1 } } })).toString("utf8"));
  assert.equal(done.reason, null);
  assert.equal(done.ledger.length, 2);
});

for (const [what, members, shown] of FIRST_REPEAT) {
  test(`R209.17: howl ingest names the first repeat met in the file: ${what}`, () => {
    assert.equal(ingested(eventWith(members)).reason, `the file is not JSON: ${twice(shown)}`);
  });
}

// --- 209.13, 209.14: the server's POSTs ------------------------------------------------------------------------------

/** Whether a text is in the ledger or in a file of the inbox of `ws`, not counting the rejected files. */
function written(ws: Workspace, text: string): boolean {
  if (existsSync(ws.ledger) && readFileSync(ws.ledger, "utf8").includes(text)) return true;
  if (!existsSync(ws.inbox)) return false;
  return readdirSync(ws.inbox)
    .filter((name) => name.endsWith(".json"))
    .some((name) => readFileSync(join(ws.inbox, name), "utf8").includes(text));
}

/** The body of an event sent to the server, with `members` written first in it. */
const sent = (members: string, extra: Record<string, unknown> = {}) => `{${members},${JSON.stringify(claim("session.started", extra)).slice(1)}`;

test("R209.13: POST /api/events with a body that names a member twice is refused with 400 and the error, and nothing is written", async () => {
  const u = await up();
  try {
    for (const [members, shown, mark] of [
      ['"session":"s1"', '"session"', "rep-13-a"],
      ['"data":{"x":{"y":1,"y":1}}', '"y"', "rep-13-b"],
    ] as const) {
      const res = await send(u.url, u.token, sent(members, { id: mark }));
      const body = (await res.json()) as { error?: string };
      assert.equal(res.status, 400, members);
      assert.equal(body.error, `the body is not JSON: ${twice(shown)}`, members);
    }
    // An event sent after them is written: when it is there, the refused ones would be too.
    const ok = await send(u.url, u.token, claim("session.started", { id: "ok-13" }));
    assert.ok(ok.ok, `${ok.status}`);
    await until(() => written(u.ws, "ok-13"), 15_000, "the event sent after them");
    assert.ok(!written(u.ws, "rep-13-a"));
    assert.ok(!written(u.ws, "rep-13-b"));
  } finally {
    await u.stop();
  }
});

/** A POST of a hook's body to the server, as the hook's command line sends it. */
function hook(url: string, token: string, body: string): Promise<Response> {
  return fetch(`${url}/api/hook`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-howl-actor": "agent-1" },
    body,
  });
}

/** The JSON of a hook of Claude Code, with `members` written first in it. */
function hookBody(ws: Workspace, session: string, members = ""): string {
  const text = JSON.stringify({ session_id: session, transcript_path: "/nowhere/t.jsonl", cwd: ws.root, hook_event_name: "SessionStart", source: "startup" });
  return members === "" ? text : `{${members},${text.slice(1)}`;
}

test("R209.14: POST /api/hook with a body that names a member twice is refused with 400 and the plain words, and nothing is written", async () => {
  const u = await up();
  try {
    for (const [members, shown] of [
      ['"session_id":"session-rep-14"', '"session_id"'],
      ['"tool_input":{"a":1,"a":2}', '"a"'],
    ] as const) {
      const res = await hook(u.url, u.token, hookBody(u.ws, "session-rep-14", members));
      assert.equal(res.status, 400, members);
      assert.equal((await res.text()).trimEnd(), `the body is not JSON: ${twice(shown)}`, members);
    }
    const ok = await hook(u.url, u.token, hookBody(u.ws, "session-ok-14"));
    assert.ok(ok.ok, `${ok.status}`);
    await until(() => written(u.ws, "session-ok-14"), 15_000, "the hook sent after them");
    assert.ok(!written(u.ws, "session-rep-14"));
  } finally {
    await u.stop();
  }
});

test("R209.17: the server's POSTs name the first repeat met in the body", async () => {
  const u = await up();
  try {
    for (const [what, members, shown] of FIRST_REPEAT) {
      const events = await send(u.url, u.token, sent(members));
      assert.equal(events.status, 400, what);
      assert.equal(((await events.json()) as { error?: string }).error, `the body is not JSON: ${twice(shown)}`, `events: ${what}`);
      const hooked = await hook(u.url, u.token, hookBody(u.ws, "session-17", members.replace(/^"data":/, '"tool_input":')));
      assert.equal(hooked.status, 400, what);
      assert.equal((await hooked.text()).trimEnd(), `the body is not JSON: ${twice(shown)}`, `hook: ${what}`);
    }
  } finally {
    await u.stop();
  }
});

// --- 209.15, 209.16: howl emit and the server's file -----------------------------------------------------------------

const TOKEN = "a".repeat(64);

/** A server of its own that takes every POST and counts it. */
async function counting(): Promise<{ url: string; posts: () => number; close: () => Promise<void> }> {
  let posts = 0;
  const server = createServer((req, res) => {
    posts++;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, posts: () => posts, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** `server.json` beside the inbox of `ws`, as `text`. */
function serverFile(ws: Workspace, text: string): void {
  mkdirSync(join(ws.home, PROJECT), { recursive: true });
  writeFileSync(join(ws.home, PROJECT, "server.json"), text);
}

const inboxCount = (ws: Workspace) => (existsSync(ws.inbox) ? readdirSync(ws.inbox).filter((n) => n.endsWith(".json")).length : 0);

const versions: [Version, string | false][] = VERSIONS.map((v) => [v, v === "rust" && !bin ? "HOWL_BIN is not set" : false]);

for (const [version, skip] of versions) {
  test(`R209.15: howl emit --data with a text that names a member twice is refused (${version}), and no event is left in the inbox or sent`, { skip }, async () => {
    for (const [data, shown] of [
      ['{"a":1,"a":2}', '"a"'],
      ['{"x":{"y":[{"z":1,"z":1}]}}', '"z"'],
    ] as const) {
      const ws = workspace();
      const server = await counting();
      try {
        serverFile(ws, JSON.stringify({ url: server.url, token: TOKEN, pid: process.pid }));
        const r = await runAsync(version, ["emit", "agent.waiting", "--data", data], ws.root, ws.env);
        assert.notEqual(r.status, 0, `${data}: ${r.stdout}${r.stderr}`);
        assert.ok(r.stderr.includes(`--data is not JSON: ${twice(shown)}`), `${data}: ${r.stderr}`);
        assert.equal(inboxCount(ws), 0, `${data}: left in the inbox`);
        assert.equal(server.posts(), 0, `${data}: sent`);
      } finally {
        await server.close();
      }
    }
  });
}

test("R209.15: howl emit --data with a repeated member gives the same words, and status, in both versions", { skip: bin ? false : "HOWL_BIN is not set" }, async () => {
  for (const data of ['{"a":1,"a":2}', '{"a":1,"b":1,"b":2,"a":2}']) {
    const said = [];
    for (const version of VERSIONS) {
      const ws = workspace();
      const r = await runAsync(version, ["emit", "agent.waiting", "--data", data], ws.root, ws.env);
      said.push({ status: r.status, stderr: r.stderr, stdout: r.stdout });
    }
    assert.deepEqual(said[0], said[1], data);
  }
});

for (const [version, skip] of versions) {
  test(`R209.17: howl emit --data names the first repeat met in the text (${version})`, { skip }, async () => {
    for (const [what, members, shown] of FIRST_REPEAT) {
      const data = `{${members.slice('"data":{'.length, -1)}}`;
      const ws = workspace();
      const r = await runAsync(version, ["emit", "agent.waiting", "--data", data], ws.root, ws.env);
      assert.ok(r.stderr.includes(`--data is not JSON: ${twice(shown)}`), `${what}: ${r.stderr}`);
    }
  });
}

test("R209.16: the Rust version reads a server file that names a member twice as no server file: the event is left in the inbox", { skip: bin ? false : "HOWL_BIN is not set" }, async () => {
  const server = await counting();
  try {
    // The first url leads nowhere; read as today, the last one wins and the event is sent.
    const ws = workspace();
    serverFile(ws, `{"url":"http://127.0.0.1:9","url":"${server.url}","token":"${TOKEN}","pid":${process.pid}}`);
    await runAsync("rust", ["emit", "agent.waiting"], ws.root, ws.env);
    assert.equal(server.posts(), 0, "sent");
    assert.equal(inboxCount(ws), 1, "left in the inbox");
  } finally {
    await server.close();
  }
});

test("R209.16: the same server file without the repeat is read: the Rust version sends the event, as today", { skip: bin ? false : "HOWL_BIN is not set" }, async () => {
  const server = await counting();
  try {
    const ws = workspace();
    serverFile(ws, `{"url":"${server.url}","token":"${TOKEN}","pid":${process.pid}}`);
    await runAsync("rust", ["emit", "agent.waiting"], ws.root, ws.env);
    assert.equal(server.posts(), 1, "sent");
  } finally {
    await server.close();
  }
});

/** A repeat beside a number beyond a double: the repeat is named first, in both versions (209.review.q1, answered 1). */
const REPEAT_AND_INFINITE: [string, string][] = [
  ["the number beyond a double first", '{"a":1e999,"a":2}'],
  ["the number beyond a double last", '{"a":2,"a":1e999}'],
  ["the number beyond a double elsewhere", '{"x":1e999,"a":1,"a":2}'],
];

for (const [what, text] of REPEAT_AND_INFINITE) {
  test(`R209.17: parseJson names a repeat before it refuses a number beyond a double: ${what}`, () => {
    assert.throws(() => parseJson(text), (e) => e instanceof NotJson && (e as Error).message === 'not JSON: the member "a" is named twice');
  });
}

test("R209.17: parseJson still refuses a number beyond a double with no repeat as not JSON", () => {
  assert.throws(() => parseJson('{"a":1e999}'), (e) => e instanceof NotJson && (e as Error).message === "not JSON");
});
