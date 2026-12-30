import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { History, redact } from "./history.ts";
import { bridge } from "./call.ts";

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "desk-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = randomBytes(32);
  const db = new History(root, key);
  return { root, key, db };
}
test("encrypted checkpoints recover interrupted calls and keep each case isolated", (t) => {
  const { root, key, db } = fixture(t);
  const a = db.create("Test one"),
    b = db.create("Test two");
  const log = db.begin(a.id, "phone", true);
  log.turn("u", "Billing", "Reference H123. Review in ten days.");
  log.turn("u", "Billing", "Reference H123. Review in ten days.");
  assert.equal(db.get(b.id).context, "");
  assert.throws(() => db.get("../"));
  for (const file of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  }))
    if (file.isFile())
      assert.ok(
        !readFileSync(join(file.parentPath, file.name)).includes("H123"),
      );
  const restored = new History(root, key);
  const saved = restored.get(a.id);
  assert.equal(saved.calls[0].turns.length, 1);
  assert.match(saved.calls[0].status, /Interrupted/);
  assert.match(saved.context, /H123/);
  assert.throws(() => new History(root, randomBytes(32)).get(a.id));
  restored.remove(a.id);
  assert.throws(() => restored.get(a.id));
  assert.equal(restored.get(b.id).name, "Test two");
});
test("live turns are written per attempt and recovered after a crash", (t) => {
  const { root, key, db } = fixture(t);
  const a = db.create("Crash");
  const log = db.begin(a.id, "phone", true);
  log.turn("1", "Billing", "Reference R7");
  log.turn("2", "Billing", "Second detail");
  log.gap("Missing audio");
  log.navigate("On hold");
  log.usage("r1", { input_tokens: 10, output_tokens: 5 });
  // The whole case is not rewritten for each turn of a live call.
  assert.equal(db.get(a.id).calls[0].turns.length, 0);
  const restored = new History(root, key);
  const call = restored.get(a.id).calls[0];
  assert.deepEqual(
    call.turns.map((x) => x.text),
    ["Reference R7", "Second detail"],
  );
  assert.ok(call.gaps.includes("Missing audio"));
  assert.deepEqual(call.navigation, ["On hold"]);
  assert.equal(call.usage.responses, 1);
  assert.match(call.status, /Interrupted/);
  assert.match(restored.get(a.id).context, /Second detail/);
});
test("recovery preserves unreadable evidence and asks for review", (t) => {
  for (const [name, label] of [
    ["transcript", /Transcript/],
    ["context", /Context audit/],
    ["status", /Status/],
  ] as const) {
    const { root, key, db } = fixture(t);
    const a = db.create("Damaged");
    const log = db.begin(a.id, "phone", true);
    log.turn("1", "Billing", "Reference R7");
    const folder = join(root, a.id, "calls", log.call.id);
    const file = join(folder, name + ".json.enc");
    const damaged = readFileSync(file);
    damaged[20] ^= 1;
    writeFileSync(file, damaged);
    const kept = () =>
      readdirSync(folder).filter((x) =>
        x.startsWith(name + ".json.enc.unreadable-"),
      );
    const saved = new History(root, key).get(a.id);
    assert.equal(kept().length, 1);
    assert.deepEqual(readFileSync(join(folder, kept()[0])), damaged);
    assert.ok(saved.calls[0].gaps.some((g) => label.test(g)));
    assert.equal(saved.calls[0].gaps.length, 2, "only the damaged part");
    assert.ok(saved.memory!.issues.length, "dialing waits for review");
    assert.equal(saved.calls[0].turns.length, name === "transcript" ? 0 : 1);
    // A second start neither repeats recovery nor touches the evidence.
    assert.equal(new History(root, key).get(a.id).calls[0].gaps.length, 2);
    assert.deepEqual(readFileSync(join(folder, kept()[0])), damaged);
  }
});
test("a missing attempt file is not reported as damaged", (t) => {
  const { root, key, db } = fixture(t);
  const a = db.create("Missing");
  const log = db.begin(a.id, "phone", true);
  const folder = join(root, a.id, "calls", log.call.id);
  rmSync(join(folder, "transcript.json.enc"));
  const call = new History(root, key).get(a.id).calls[0];
  assert.equal(call.gaps.length, 1);
  assert.ok(!readdirSync(folder).some((x) => x.includes("unreadable")));
});
test("a crash between preserving evidence and saving still reports the gap", (t) => {
  const { root, key, db } = fixture(t);
  const a = db.create("Twice");
  const log = db.begin(a.id, "phone", true);
  const file = join(root, a.id, "calls", log.call.id, "transcript.json.enc");
  renameSync(file, file + ".unreadable-earlier");
  const call = new History(root, key).get(a.id).calls[0];
  assert.ok(call.gaps.some((g) => /Transcript/.test(g)));
});
test("the first reply audio is forwarded before any storage write", (t) => {
  const { db } = fixture(t);
  const log = db.begin(db.create("Order").id, "phone", true);
  const events: string[] = [];
  const checkpoint = log.checkpoint.bind(log);
  log.checkpoint = (milestone) => {
    events.push("write");
    checkpoint(milestone);
  };
  const b = bridge(
    "M",
    () => {},
    (e) => events.push(String(e.event)),
    log,
  );
  b.ai({ type: "input_audio_buffer.speech_stopped" });
  b.ai({ type: "response.output_audio.delta", item_id: "a", delta: "AQID" });
  assert.deepEqual(events, ["media", "mark"]);
  b.ai({ type: "response.done", response: { id: "r", usage: {} } });
  assert.equal(db.get(log.c.id).calls[0].latency?.count, 0);
  log.finish("Ended");
  assert.equal(db.get(log.c.id).calls[0].latency?.count, 1);
});
test("reply latency is measured from the end of the caller's speech", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const { db } = fixture(t);
  const log = db.begin(db.create("Latency").id, "phone", true);
  const b = bridge(
    "M",
    () => {},
    () => {},
    log,
  );
  const delta = () =>
    b.ai({
      type: "response.output_audio.delta",
      item_id: "a" + Date.now(),
      delta: "AQID",
    });
  delta();
  assert.equal(log.call.latency?.count, 0, "no reply without caller speech");
  b.ai({ type: "input_audio_buffer.speech_stopped" });
  t.mock.timers.tick(800);
  delta();
  delta();
  assert.deepEqual(log.call.latency, { count: 1, total: 800, max: 800 });
  b.ai({ type: "input_audio_buffer.speech_stopped" });
  t.mock.timers.tick(1600);
  delta();
  assert.deepEqual(log.call.latency, { count: 2, total: 2400, max: 1600 });
  // A reply that arrives minutes later says nothing about responsiveness.
  b.ai({ type: "input_audio_buffer.speech_stopped" });
  t.mock.timers.tick(60000);
  delta();
  assert.deepEqual(log.call.latency, { count: 2, total: 2400, max: 1600 });
});
test("redact identifiers and exclude simulation from phone memory", (t) => {
  const { db } = fixture(t),
    a = db.create("Case");
  assert.doesNotMatch(
    redact(
      "123-45-6789 one two three four five six seven eight nine test@example.com",
    ),
    /6789|eight|example/,
  );
  const log = db.begin(a.id, "simulation", true);
  log.turn("1", "Billing", "Fake code H123");
  log.finish("Ended");
  assert.equal(db.get(a.id).context, "");
});
test("playback acknowledgement, ordered speech, withdrawal and usage deduplication", (t) => {
  const { db } = fixture(t),
    a = db.create("Voice");
  const log = db.begin(a.id, "phone", true);
  const ai: any[] = [],
    phone: any[] = [];
  const b = bridge(
    "M",
    (x) => ai.push(x),
    (x) => phone.push(x),
    log,
  );
  assert.ok(ai[0].session.audio.input.transcription);
  b.ai({ type: "input_audio_buffer.speech_started", item_id: "u" });
  b.ai({ type: "response.output_audio.delta", item_id: "a", delta: "AA==" });
  b.ai({
    type: "response.output_audio_transcript.done",
    item_id: "a",
    transcript: "Thank you.",
  });
  b.ai({ type: "response.output_audio.done", item_id: "a" });
  b.phone(phone[1]);
  b.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "u",
    transcript: "Reference H999",
  });
  b.ai({ type: "response.output_audio.delta", item_id: "b", delta: "AA==" });
  b.ai({
    type: "response.output_audio_transcript.done",
    item_id: "b",
    transcript: "Not played",
  });
  b.ai({ type: "input_audio_buffer.speech_started", item_id: "c" });
  log.withdraw();
  b.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "c",
    transcript: "Private information",
  });
  for (let i = 0; i < 2; i++)
    b.ai({
      type: "response.done",
      response: {
        id: "r1",
        usage: {
          input_tokens: 12,
          output_tokens: 4,
          input_token_details: { audio_tokens: 10 },
          output_token_details: { audio_tokens: 4 },
        },
      },
    });
  log.finish("Ended");
  const saved = db.get(a.id).calls[0];
  assert.deepEqual(
    saved.turns.map((x) => x.text),
    ["Reference H999", "Thank you."],
  );
  assert.equal(saved.usage.input, 12);
  assert.equal(saved.usage.output, 4);
  assert.ok(saved.gaps.length);
  const next = db.begin(a.id, "phone", false);
  const config: any[] = [];
  bridge(
    "N",
    (x) => config.push(x),
    () => {},
    next,
  );
  assert.match(config[0].session.instructions, /H999/);
  assert.ok(!config[0].session.audio.input.transcription);
});
test("a saved correction survives restart without rewriting a turn", (t) => {
  const { db, key, root } = fixture(t);
  const c = db.create("Own");
  const log = db.begin(c.id, "phone", true);
  log.turn("a", "Billing", "Claim pending");
  log.finish("Ended");
  db.note(c.id, "Reference H567");
  const current = new History(root, key).get(c.id);
  assert.match(current.context, /H567/);
  assert.equal(current.calls[0].turns[0].text, "Claim pending");
});
import { desk } from "./desk.ts";
import { Calls } from "./call.ts";
test("history requires owner access and rejects stale memory approval", async (t) => {
  const { db } = fixture(t),
    c = db.create("X");
  const calls = new Calls(
    "secret",
    async () => assert.fail("unexpected dial"),
    async () => {},
  );
  assert.equal((await desk(db, calls, "", "/history", "wrong", {})).code, 401);
  db.note(c.id, "changed");
  assert.equal(
    (
      await desk(db, calls, "owner", "/confirm-test", "secret", {
        id: c.id,
        confirm: true,
        context: "",
        consent: true,
      })
    ).code,
    409,
  );
});
test("older references survive repeated calls, with a separate simulation brief", (t) => {
  const { db } = fixture(t),
    c = db.create("History");
  const sim = db.begin(c.id, "simulation", true);
  sim.turn("a", "Billing", "Example H123");
  sim.finish("Ended");
  const next = db.begin(c.id, "simulation", true);
  assert.match(next.memory, /H123/);
  next.finish("Ended");
  for (let i = 0; i < 8; i++) {
    const log = db.begin(c.id, "phone", true);
    log.turn("b", "Billing", i ? "Still pending" : "Reference H456");
    log.finish("Ended");
  }
  const saved = db.get(c.id);
  assert.match(saved.context, /H456/);
  assert.doesNotMatch(saved.context, /H123/);
});
test("incomplete turns and missing consent never become memory", (t) => {
  const { db } = fixture(t),
    c = db.create("Private");
  const log = db.begin(c.id, "phone", false);
  log.turn("b", "Billing", "Never save this");
  log.finish("Ended");
  assert.doesNotMatch(JSON.stringify(db.get(c.id)), /Never save/);
});
test("phone estimate counts started minutes, text and audio and distinguishes missing usage", (t) => {
  const { db } = fixture(t);
  const log = db.begin(db.create("Costs").id, "phone", true);
  log.call.connected = Date.now() - 61000;
  log.usage("r", {
    input_tokens: 1000,
    output_tokens: 200,
    input_token_details: { audio_tokens: 800 },
    output_token_details: { audio_tokens: 100 },
  });
  log.finish("Ended");
  assert.equal(log.call.estimate.twilio!.toFixed(4), "0.0368");
  assert.equal(log.call.estimate.openai!.toFixed(5), "0.01036");
  const empty = db.begin(log.c.id, "phone", false);
  empty.finish("Dial failed");
  assert.equal(empty.call.estimate.openai, null);
});

test("case review survives restart and only selected summaries reach phone memory", (t) => {
  const { root, key, db } = fixture(t);
  const a = db.create("Example"),
    b = db.create("Other");
  const input = {
    version: 0,
    status: "Waiting",
    due: "2027-03-01",
    next: "Check reply",
    disputed: "45.01",
    recovered: "10",
    entry: {
      kind: "Receipt",
      date: "2026-11-01",
      text: "Private credit",
      share: false,
      file: Buffer.from("%PDF-1.7 synthetic").toString("base64"),
    },
  };
  db.track(a.id, input);
  const restored = new History(root, key);
  const c = restored.get(a.id),
    item = c.tracker!.entries[0];
  assert.equal(c.tracker!.disputed, 4501);
  assert.equal(c.tracker!.recovered, 1000);
  assert.doesNotMatch(c.context, /Private credit|Check reply/);
  assert.equal(restored.attachment(a.id, item.id), input.entry.file);
  assert.throws(() => restored.attachment(b.id, item.id));
  assert.throws(() => restored.track(a.id, input));
  restored.track(a.id, {
    ...input,
    version: 1,
    entry: {
      kind: "Message",
      date: "2026-11-10",
      text: "Reply R42",
      share: true,
    },
  });
  const log = restored.begin(a.id, "phone", true);
  assert.match(log.memory, /Reply R42/);
  assert.doesNotMatch(log.memory, /Private credit|PDF/);
  log.turn("1", "Billing", "Reference B123");
  log.finish("Done");
  assert.match(restored.get(a.id).context, /B123/);
  assert.equal(restored.get(b.id).context, "");
  assert.ok(
    !readFileSync(join(root, a.id, "case.json.enc")).includes("Private credit"),
  );
  restored.track(a.id, {
    ...input,
    version: 2,
    entry: undefined,
    remove: item.id,
  });
  assert.throws(() => restored.attachment(a.id, item.id));
});
test("reject malformed case changes before writing", (t) => {
  const { db } = fixture(t),
    c = db.create("Sample");
  const input = {
    version: 0,
    status: "Open",
    due: "",
    next: "",
    disputed: "10",
    recovered: "0",
  };
  for (const change of [
    { due: "2027-02-29" },
    { recovered: "11" },
    { disputed: "1.234" },
    { status: "unknown" },
    {
      entry: {
        kind: "Bill",
        date: "2026-01-01",
        text: "x",
        share: true,
        file: "bad",
      },
    },
  ]) {
    assert.throws(() => db.track(c.id, { ...input, ...change }));
  }
  assert.equal(db.get(c.id).tracker, undefined);
});

test("owner can withdraw a summary without losing the source or private follow-up", (t) => {
  const { db } = fixture(t),
    c = db.create("Example");
  db.track(c.id, {
    version: 0,
    status: "Waiting",
    due: "2027-01-01",
    next: "Verify records",
    disputed: "100",
    recovered: "20",
    entry: {
      kind: "Claim",
      text: "Claim REF",
      date: "2026-11-01",
      share: true,
    },
  });
  const before = db.get(c.id);
  const item = before.tracker!.entries[0].id;
  assert.match(before.context, /Claim REF/);
  db.track(c.id, { version: 1, item, share: false });
  const after = db.get(c.id);
  assert.equal(after.context, "");
  assert.equal(after.tracker!.entries[0].text, "Claim REF");
  assert.equal(after.tracker!.next, "Verify records");
  assert.equal(after.tracker!.status, "Waiting");
  assert.throws(() => db.track(c.id, { version: 1, item, share: true }));
});

test("preserve claim counts after private fields", () => {
  for (const count of ["2 claims", "12 claims", "1 claim"]) {
    const reply = count + " pending, reference number 88421.";
    assert.equal(
      redact("I verified your account number. " + reply),
      "I verified your [private]. " + reply,
    );
  }
});
for (const value of ["W12AB3456", "1/5/1980", "12/25/1980", "A12-B34X"]) {
  test("redact a complete resumed value " + value, () => {
    const field = value.includes("/") ? "DOB" : "member ID";
    assert.equal(
      redact(field + " is. " + value + ". Reference 88421."),
      "[private]. Reference 88421.",
    );
  });
}
