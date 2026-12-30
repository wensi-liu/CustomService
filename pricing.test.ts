import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { History } from "./history.ts";
import { Calls, seconds } from "./call.ts";
import { desk } from "./desk.ts";
import { control } from "./web.ts";
import { model, quoteFor, rates, ratesFor } from "./pricing.ts";

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pricing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = randomBytes(32);
  const db = new History(root, key);
  return { root, key, db, id: db.create("Demo").id };
}

test("an attempt records the model it used and prices from those rates", (t) => {
  const { db, id } = fixture(t);
  const log = db.begin(id, "phone", true);
  assert.equal(log.call.model, model);
  assert.deepEqual(log.call.rates, rates[model]);
  log.call.connected = Date.now() - 61000;
  log.usage("r1", {
    input_tokens: 1000,
    output_tokens: 500,
    input_token_details: { audio_tokens: 800 },
    output_token_details: { audio_tokens: 400 },
  });
  log.finish("Ended");
  const call = db.get(id).calls[0];
  const r = call.rates!;
  assert.equal(call.estimate.twilio, 2 * r.minute);
  assert.equal(
    call.estimate.openai,
    (r.audioIn * 800 + r.audioOut * 400 + r.textIn * 200 + r.textOut * 100) /
      1e6,
  );
});

test("a stored attempt keeps its original rates when the pilot rates change", (t) => {
  const { db, id } = fixture(t);
  const log = db.begin(id, "phone", true);
  log.call.rates = { ...rates[model], minute: 1, audioOut: 100 };
  log.call.connected = Date.now() - 1000;
  log.usage("r1", {
    output_tokens: 10,
    output_token_details: { audio_tokens: 10 },
  });
  log.finish("Ended");
  const call = db.get(id).calls[0];
  assert.equal(call.estimate.twilio, 1);
  assert.equal(call.estimate.openai, (100 * 10) / 1e6);
});

test("a model without verified rates never dials", () => {
  assert.equal(ratesFor(model).audioOut, 20);
  assert.throws(() => ratesFor("unpriced"));
  assert.throws(() => ratesFor(""));
});

test("confirmation is bound to the displayed price, limit and destination", async (t) => {
  const { db, id } = fixture(t);
  let dialed = 0;
  const calls = new Calls(
    "owner",
    async () => {
      dialed++;
      return "CA";
    },
    async () => {},
  );
  const to = "+15555550100";
  const attempt = (quote: unknown) =>
    desk(db, calls, to, "/confirm-test", "owner", {
      id,
      confirm: true,
      consent: true,
      context: db.get(id).context,
      quote,
    });
  const shown = async () =>
    (await control(calls, to, "/status", "owner")).quote!;
  const before = await shown();
  assert.match(before.text, /gpt-realtime-2.1-mini · 5 min limit/);
  assert.match(before.text, /\$0\.18 for 5 min/);
  const original = rates[model].minute;
  t.after(() => {
    rates[model].minute = original;
  });
  // Same model, new price: the reviewed quote no longer authorizes a call.
  rates[model].minute = 0.05;
  const after = await shown();
  assert.match(after.text, /\$0\.34 for 5 min/);
  assert.notEqual(after.id, before.id);
  for (const stale of [
    before.id,
    model,
    undefined,
    quoteFor(model, seconds * 2, to).id,
    quoteFor(model, seconds, "+15555550199").id,
  ])
    assert.equal((await attempt(stale)).code, 409);
  assert.equal(dialed, 0);
  assert.equal(db.get(id).calls.length, 0);
  assert.equal((await attempt(after.id)).code, 201);
  assert.equal(dialed, 1);
  assert.equal(db.get(id).calls[0].rates!.minute, 0.05);
  await calls.stop();
});

test("answer detection is charged once, apart from connected minutes", (t) => {
  const { db, id } = fixture(t);
  for (const navigation of [false, true]) {
    const log = db.begin(id, "phone", true, undefined, navigation);
    assert.equal(log.call.answerDetection, !navigation);
    log.answered("human");
    log.call.connected = Date.now() - 61000;
    log.checkpoint();
    log.checkpoint();
    log.finish("Ended");
    const { estimate } = db.get(id).calls[0];
    assert.equal(estimate.twilio, 2 * rates[model].minute);
    assert.equal(estimate.detection, navigation ? 0 : 0.0075);
  }
});

test("a verdict before the stream attaches still records its known fee", async (t) => {
  const { db, id } = fixture(t);
  const calls = new Calls(
    "owner",
    async () => "CA",
    async () => {},
  );
  calls.journal = db.begin(id, "phone", true);
  await calls.start("owner", { confirm: true });
  calls.answered(calls.path!, "CA", "machine_start");
  await new Promise((resolve) => setImmediate(resolve));
  const screened = db.get(id).calls[0];
  assert.ok(screened.ended);
  assert.deepEqual(screened.estimate, {
    twilio: null,
    detection: 0.0075,
    openai: null,
  });
  // Without an answer or a verdict, whether the fee applies is unknown.
  const unanswered = db.begin(id, "phone", true);
  unanswered.finish("no-answer");
  assert.equal(db.get(id).calls[0].estimate.detection, null);
});

test("a simulation stays offline with no model or rate card, even after a restart", (t) => {
  const { db, id, root, key } = fixture(t);
  const done = db.begin(id, "simulation", true);
  done.finish("Ended");
  db.begin(id, "simulation", true);
  for (const call of new History(root, key).get(id).calls) {
    assert.equal(call.model, null);
    assert.equal(call.rates, null);
    assert.equal(call.answerDetection, false);
    assert.deepEqual(call.estimate, {
      twilio: null,
      detection: 0,
      openai: null,
    });
  }
});

test("server binds each approved quote to its model and rejects unsupported Live features", async (t) => {
  const { db, id } = fixture(t);
  const calls = new Calls(
    "owner",
    async () => "CA",
    async () => {},
  );
  t.after(() => calls.stop());
  const to = "+15555550100";
  const request = (name: string, extra = {}) =>
    desk(db, calls, to, "/confirm-test", "owner", {
      id,
      context: db.get(id).context,
      consent: true,
      confirm: true,
      quote: quoteFor(name, 300, to).id,
      ...extra,
    });
  for (const name of ["gpt-realtime-2.1", "gpt-live-1.2"]) {
    if (name === "gpt-live-1.2") {
      for (const param of [{ menu: true }, { ticket: "test" }])
        assert.equal((await request(name, param)).code, 409);
    }
    assert.equal((await request(name)).code, 201);
    assert.equal(calls.journal?.call.model, name);
    await calls.stop();
  }
  assert.match(quoteFor("gpt-live-1.2", 300, to).text, /\$0\.35/);
  assert.equal(ratesFor("gpt-realtime-2.1").audioOut, 64);
});

test("Live estimates active session time including setup and ringing independently of Twilio", (t) => {
  const { db, id } = fixture(t);
  const log = db.begin(id, "phone", false, undefined, false, "gpt-live-1.2");
  log.call.liveStarted = 1000;
  log.call.liveEnded = 121000;
  log.finish("No answer");
  const saved = db.get(id).calls[0];
  assert.equal(saved.estimate.openai, 0.1);
  assert.equal(saved.estimate.twilio, null);
});

test("retired models are archive-only and 2.1 uses the current rate cards", () => {
  assert.equal(model, "gpt-realtime-2.1-mini");
  assert.equal(ratesFor(model).textOut, 2.4);
  assert.equal(ratesFor("gpt-realtime-2.1").textOut, 24);
  for (const old of ["gpt-realtime", "gpt-realtime-mini"])
    assert.throws(() => quoteFor(old, 300, "owner"));
});
