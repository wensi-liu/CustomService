import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { History } from "./history.ts";
import { Calls } from "./call.ts";
import { desk } from "./desk.ts";
import { model, rates, ratesFor } from "./pricing.ts";

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pricing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32));
  return { db, id: db.create("Demo").id };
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
  const r = call.rates;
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
  assert.throws(() => ratesFor("gpt-realtime"));
  assert.throws(() => ratesFor(""));
});

test("the confirmed quote must name the model the server will use", async (t) => {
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
  const attempt = (quoted: unknown) =>
    desk(db, calls, "+15555550100", "/confirm-test", "owner", {
      id,
      confirm: true,
      consent: true,
      context: db.get(id).context,
      model: quoted,
    });
  assert.equal((await attempt("gpt-realtime")).code, 409);
  assert.equal((await attempt(undefined)).code, 409);
  assert.equal(dialed, 0);
  assert.equal(db.get(id).calls.length, 0);
  assert.equal((await attempt(model)).code, 201);
  assert.equal(dialed, 1);
  assert.equal(db.get(id).calls[0].model, model);
  await calls.stop();
});
