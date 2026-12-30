import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { History, type Attempt } from "./history.ts";
import { compose, scopeOf } from "./memory.ts";
import { Calls, bridge, seconds } from "./call.ts";
import { desk } from "./desk.ts";
import { model, quoteFor } from "./pricing.ts";
function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "audit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = randomBytes(32),
    db = new History(root, key),
    id = db.create("Demo").id;
  return { root, key, db, id };
}
test("frozen handoffs retain every turn including early non-keyword details across restart and correction", (t) => {
  const { db, id, root, key } = fixture(t);
  db.note(id, "Owner objective");
  const a = db.begin(id, "phone", true);
  a.turn("a", "Billing", "The missing form is blue.");
  a.turn("b", "Assistant", "Please send confirmation by email.");
  for (let i = 0; i < 7; i++) a.turn("b" + i, "Billing", "Claim review " + i);
  a.turn(
    "c",
    "Billing",
    "Reference R45. We will email the decision by 2027-04-07.",
  );
  a.finish("Ended");
  const first = db.get(id).calls[0];
  assert.match(first.audit!.after!.text, /#1 Billing.*blue/);
  assert.match(first.audit!.after!.text, /#2 Assistant/);
  assert.match(first.audit!.after!.status, /Waiting/);
  assert.match(first.audit!.after!.next, /2027-04-07/);
  assert.match(first.audit!.before!.text, /Owner objective/);
  const stored = readFileSync(
    join(root, id, "calls", first.id, "context.json.enc"),
  );
  assert.ok(!stored.includes("blue"));
  const restored = new History(root, key);
  const b = restored.begin(id, "phone", true);
  assert.equal(b.memory, first.audit!.after!.text);
  const ai: any[] = [];
  bridge(
    "M",
    (x) => ai.push(x),
    () => {},
    b,
  );
  assert.ok(ai[0].session.instructions.includes(JSON.stringify(b.memory)));
  b.turn("b1", "Billing", "We could not process the request.");
  b.finish("Ended");
  restored.note(id, "Correction");
  assert.deepEqual(restored.get(id).calls[1].audit, first.audit);
  assert.equal(restored.get(id).calls[0].audit!.before!.text, b.memory);
  assert.equal(restored.get(restored.create("Other").id).context, "");
});
test("gaps and overflow block a paid call until reviewed without discarding the source", async (t) => {
  const { db, id } = fixture(t);
  const calls = new Calls(
    "owner",
    async () => assert.fail("unexpected charge"),
    async () => {},
  );
  const a = db.begin(id, "phone", true);
  a.turn("1", "Billing", "A".repeat(9000) + "END");
  a.gap("Missing audio");
  a.finish("Interrupted");
  const c = db.get(id);
  assert.match(c.context, /END/);
  assert.ok(c.memory!.issues.length >= 2);
  const attempt = () =>
    desk(db, calls, "owner", "/confirm-test", "owner", {
      id,
      confirm: true,
      consent: true,
      quote: quoteFor(model, seconds, "owner").id,
      context: db.get(id).context,
    });
  assert.equal((await attempt()).code, 409);
  assert.equal(db.get(id).calls.length, 1);
  const update = {
    id,
    call: a.call.id,
    revision: 0,
    text: "Ask again about the missing part.",
  };
  const review = () =>
    desk(db, calls, "owner", "/review-memory", "owner", update);
  assert.equal((await review()).code, 200);
  assert.notEqual((await review()).code, 200);
  const fixed = db.get(id);
  assert.equal(fixed.memory!.issues.length, 0);
  assert.match(fixed.context, /Ask again/);
  assert.match(fixed.calls[0].turns[0].text, /END/);
  assert.match(fixed.calls[0].audit!.after!.text, /END/);
  assert.equal(fixed.calls[0].audit!.reviews.length, 1);
});
test("recovery marks missing context, keeps navigation and simulation separate", (t) => {
  const { db, id, key, root } = fixture(t);
  const a = db.begin(id, "phone", true);
  a.turn("1", "Billing", "Reference H99");
  const restored = new History(root, key);
  assert.match(restored.get(id).calls[0].audit!.after!.status, /Review/);
  const sim = restored.begin(id, "simulation", true);
  assert.doesNotMatch(sim.memory, /H99/);
  sim.turn("s", "Billing", "Simulation H234");
  sim.finish("Ended");
  const nav = restored.begin(id, "phone", true, undefined, true);
  assert.equal(nav.memory, "");
  nav.turn("t", "Billing", "PRIVATE PERSONAL DATA");
  nav.navigate("Transfer announced · listening only");
  nav.finish("Silent end after transfer");
  const again = restored.begin(id, "phone", true, undefined, true);
  assert.match(again.memory, /transfer/i);
  assert.doesNotMatch(again.memory, /H99|H234|PRIVATE/);
  assert.doesNotMatch(restored.get(id).context, /H234|PRIVATE/);
});

import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import { prepareVoice } from "./stream.ts";
test("Twilio cannot dial before exact model context acknowledgement, greeting waits for attachment", async (t) => {
  const { db, id } = fixture(t);
  db.note(id, "Verify the prior decision");
  for (const mismatch of [true, false]) {
    const ws = new EventEmitter() as EventEmitter & {
      send: (s: string) => void;
      close: () => void;
    };
    const sent: any[] = [];
    ws.send = (s) => sent.push(JSON.parse(s));
    ws.close = () => {};
    let dialed = 0;
    const calls = new Calls(
      "owner",
      async () => {
        dialed++;
        return "CA";
      },
      async () => {},
    );
    calls.journal = db.begin(id, "phone", true);
    calls.preflight = () =>
      prepareVoice(() => ws as unknown as WebSocket, calls);
    const starting = calls.start("owner", { confirm: true });
    ws.emit("open");
    assert.equal(dialed, 0);
    assert.match(sent[0].session.instructions, /Verify the prior decision/);
    ws.emit(
      "message",
      JSON.stringify({
        type: "session.updated",
        session: {
          model: "gpt-realtime-mini",
          instructions: mismatch ? "missing" : sent[0].session.instructions,
        },
      }),
    );
    assert.equal(await starting, mismatch ? 503 : 201);
    assert.equal(dialed, mismatch ? 0 : 1);
    assert.equal(sent.length, 1);
    if (!mismatch) {
      assert.ok(calls.journal!.call.audit!.loaded);
      calls.prepared!("M", () => {});
      assert.equal(sent[1].type, "response.create");
    }
    await calls.stop();
  }
});

// Locally imported Twilio navigation transcripts carry no audit block, so the
// Imported status suffix is the only thing keeping them out of phone memory.
test("imported navigation transcripts never enter phone memory", (t) => {
  const { db, id } = fixture(t);
  const c = db.get(id);
  const at = Date.now() - 60000;
  const imported = {
    id: randomUUID(),
    mode: "phone",
    started: at,
    updated: at,
    ended: at,
    approvedFields: [],
    status: "Completed · 26s · Imported",
    navigation: ["Greeting and caller type question"],
    turns: [
      {
        id: randomUUID(),
        at,
        speaker: "Billing",
        text: "Thank you for calling. Please say the reason for your call.",
      },
    ],
    summary: "",
    gaps: [],
    estimate: { twilio: null, openai: null },
    usage: {
      input: 0,
      output: 0,
      audioIn: 0,
      audioOut: 0,
      cached: 0,
      responses: 0,
    },
  } as unknown as Attempt;
  c.calls.unshift(imported);
  db.save(c, imported);
  db.save(c);
  const reloaded = db.get(id);
  assert.equal(scopeOf(reloaded.calls[0]), "navigation");
  assert.equal(reloaded.context, "");
  assert.doesNotMatch(
    db.begin(id, "phone", true).memory,
    /reason for your call/,
  );
  assert.match(compose(reloaded, "navigation").text, /Navigation incomplete/);
});

test("each checkpoint refusal reports a distinguishable reason", async (t) => {
  const { db, id } = fixture(t);
  const calls = new Calls(
    "owner",
    async () => assert.fail("unexpected charge"),
    async () => {},
  );
  const log = db.begin(id, "phone", true);
  log.turn("1", "Billing", "Reference R1");
  log.finish("Ended");
  const call = log.call.id;
  const post = (data: Record<string, unknown>) =>
    desk(db, calls, "owner", "/review-memory", "owner", data);
  const unknown = randomUUID();
  assert.equal(
    (await post({ id: unknown, call, revision: 0, text: "x" })).code,
    404,
  );
  assert.equal(
    (await post({ id: "not-a-case", call, revision: 0, text: "x" })).code,
    404,
  );
  assert.equal(
    (await post({ id, call: unknown, revision: 0, text: "x" })).code,
    404,
  );
  assert.equal((await post({ id, call, revision: 0, text: "  " })).code, 400);
  assert.equal((await post({ id, call, revision: 0, text: 5 })).code, 400);
  assert.equal(
    (await post({ id, call, revision: 0, text: "y".repeat(5001) })).code,
    400,
  );
  assert.equal((await post({ id, call, revision: 3, text: "ok" })).code, 409);
  assert.equal((await post({ id, call, revision: 0, text: "ok" })).code, 200);
  assert.equal(
    (await post({ id, call, revision: 0, text: "again" })).code,
    409,
  );
});

test("two checkpoints link across calls and preserve the original evidence", (t) => {
  const { db, id, root, key } = fixture(t);
  const add = (text: string) => {
    const log = db.begin(id, "phone", true);
    log.turn("a", "Billing", text);
    log.finish("Ended");
    return log.call.id;
  };
  const first = add("Early detail");
  db.checkpoint(
    id,
    { call: first, revision: 0, text: "Keep reference A" },
    (s) => s,
  );
  const second = add("New detail");
  assert.match(db.preview(db.get(id), (s) => s).draft, /Keep reference A/);
  db.checkpoint(
    id,
    { call: second, revision: 0, text: "A needs review" },
    (s) => s,
  );
  add("Latest detail");
  const c = new History(root, key).get(id);
  assert.equal(c.calls[1].audit?.reviews[0].previous, first);
  assert.match(c.context, /A needs review/);
  assert.match(c.context, /Latest detail/);
  assert.doesNotMatch(c.context, /Early detail|New detail/);
  assert.match(c.calls[2].audit!.after!.text, /Early detail/);
  assert.match(c.calls[1].audit!.after!.text, /New detail/);
});

test("a call screened out before any conversation leaves case memory unchanged", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const consent of [true, false])
    for (const verdict of ["machine_start", "unknown", undefined]) {
      const { db, id } = fixture(t);
      const earlier = db.begin(id, "phone", true);
      earlier.turn("1", "Billing", "We will email the decision by 2027-04-07.");
      earlier.finish("Ended");
      const before = db.get(id).memory!;
      assert.match(before.status, /Waiting/);
      const calls = new Calls(
        "owner",
        async () => "CA",
        async () => {},
      );
      calls.journal = db.begin(id, "phone", consent);
      await calls.start("owner", { confirm: true });
      const path = calls.path!;
      assert.ok(calls.attach(path, "CA"));
      calls.whenAnswered(() => assert.fail("spoke to a machine"));
      if (verdict) calls.answered(path, "CA", verdict);
      else t.mock.timers.tick(15000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(calls.path, undefined);
      const saved = db.get(id);
      assert.deepEqual(saved.memory, before);
      assert.equal(saved.calls.length, 2);
      assert.ok(saved.calls[0].connected);
      assert.ok(saved.calls[0].estimate.twilio);
      const next = await desk(db, calls, "owner", "/confirm-test", "owner", {
        id,
        confirm: true,
        consent: true,
        context: saved.context,
        quote: quoteFor(model, seconds, "owner").id,
      });
      assert.equal(next.code, 201);
      await calls.stop();
    }
});
test("a conversation cut short after a person answered still needs review", async (t) => {
  const { db, id } = fixture(t);
  const calls = new Calls(
    "owner",
    async () => "CA",
    async () => {},
  );
  calls.journal = db.begin(id, "phone", true);
  await calls.start("owner", { confirm: true });
  const path = calls.path!;
  calls.attach(path, "CA");
  // Later verdicts cannot relabel a call that already reached a person.
  for (const by of ["human", "unknown", "machine_start"])
    calls.answered(path, "CA", by);
  await calls.stop();
  const saved = db.get(id);
  assert.equal(saved.calls[0].answer, "human");
  assert.ok(saved.memory!.issues.length);
});
