import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { History } from "./history.ts";
import { bridge } from "./call.ts";

function setup(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "follow-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = randomBytes(32),
    db = new History(root, key),
    id = db.create("Demo").id;
  return { root, key, db, id };
}
test("request documentation without committing and distinguish a request from a promise", (t) => {
  const { db, id } = setup(t);
  const messages: any[] = [];
  bridge(
    "MZ",
    (x) => messages.push(x),
    () => {},
  );
  const instructions = messages[0].session.instructions;
  for (const rule of [
    /secure portal/i,
    /email/i,
    /waive/i,
    /payment arrangements/i,
    /expected delivery/i,
    /no authority/i,
  ])
    assert.match(instructions, rule);
  const log = db.begin(id, "phone", true);
  log.turn("a", "Assistant", "Could you email written confirmation?");
  log.turn("b", "Billing", "We cannot email confirmation. Reference H123.");
  log.finish("Done");
  const f = db.get(id).calls[0].followUp!;
  assert.equal(f.reference, "H123");
  assert.equal(f.state, "Requested");
  assert.equal(f.due, "");
  const muted = db.begin(id, "phone", false);
  muted.finish("Done");
  assert.equal(db.get(id).calls[0].followUp, undefined);
});
test("review promises and link the correct incoming message across restarts", (t) => {
  const { db, id, root, key } = setup(t);
  const log = db.begin(id, "phone", true);
  log.turn(
    "a",
    "Billing",
    "Your reference number is AB-42. We'll email the decision within 3 business days.",
  );
  log.finish("Done");
  const call = log.call.id;
  const draft = db.get(id).calls[0].followUp!;
  assert.equal(draft.state, "Promised");
  assert.equal(draft.channel, "Email");
  assert.equal(draft.reference, "AB-42");
  assert.equal(draft.due, "");
  assert.match(draft.evidence, /3 business days/);
  const review = {
    call,
    version: 0,
    state: "Promised",
    channel: "Portal",
    reference: "XYZ-9",
    due: "2027-02-01",
  };
  assert.throws(() => db.review(id, { ...review, due: "2027-02-31" }));
  assert.throws(() => db.review(db.create("Other").id, review));
  db.review(id, review);
  assert.throws(() => db.review(id, review));
  const restored = new History(root, key);
  assert.equal(restored.get(id).calls[0].followUp?.due, review.due);
  const entry = {
    kind: "Message",
    date: "2027-01-30",
    text: "Written result ZZZ",
    share: false,
    replyTo: call,
  };
  const update = {
    status: "Review",
    next: "Check",
    due: "",
    version: 0,
    entry,
    disputed: "0",
    recovered: "0",
  };
  assert.throws(() =>
    restored.track(id, { ...update, entry: { ...entry, replyTo: "unknown" } }),
  );
  restored.track(id, update);
  const c = restored.get(id);
  assert.equal(c.tracker!.entries[0].replyTo, call);
  assert.doesNotMatch(c.context, /ZZZ|XYZ-9/);
  restored.track(id, {
    version: 1,
    item: c.tracker!.entries[0].id,
    share: true,
  });
  assert.match(restored.get(id).context, /ZZZ/);
});
test("dates stay attached to the promise and later corrections flag review", (t) => {
  const { db, id } = setup(t);
  const log = db.begin(id, "phone", true);
  log.turn(
    "1",
    "Billing",
    "Service date 2025-04-04. We will post the letter in your secure portal by 2027-01-20.",
  );
  log.finish("Done");
  assert.equal(db.get(id).calls[0].followUp?.due, "2027-01-20");
  const next = db.begin(id, "phone", true);
  next.turn("1", "Billing", "I will email the letter tomorrow.");
  next.turn("2", "Billing", "Actually, we cannot email it.");
  next.finish("Done");
  assert.notEqual(db.get(id).calls[0].followUp?.state, "Promised");
});

test("recognize a spoken delivery date without picking up unrelated dates", (t) => {
  const { db, id } = setup(t);
  function result(text: string) {
    const log = db.begin(id, "phone", true);
    log.turn("1", "Billing", text);
    log.finish("Done");
    return db.get(id).calls[0].followUp;
  }
  assert.equal(
    result("We'll email your letter by January 9th, 2027.")?.due,
    "2027-01-09",
  );
  assert.equal(
    result("I will email your letter. Your appointment is on 2027-02-01.")?.due,
    "",
  );
  assert.equal(
    result("We’ll email a letter by 2027-04-20 if you accept.")?.due,
    "",
  );
  assert.equal(result("I will email the letter by 2027-02-31.")?.due, "");
});
test("a simulation reply stays isolated from paid phone context", (t) => {
  const { db, id } = setup(t);
  const log = db.begin(id, "simulation", true);
  log.turn("1", "Billing", "We will email the proposal.");
  log.finish("Done");
  const entry = {
    kind: "Message",
    date: "2026-12-01",
    text: "Fictional proposal",
    share: false,
    replyTo: log.call.id,
  };
  db.track(id, {
    version: 0,
    status: "Review",
    due: "",
    next: "",
    disputed: "0",
    recovered: "0",
    entry,
  });
  assert.throws(() =>
    db.track(id, {
      item: db.get(id).tracker!.entries[0].id,
      share: true,
      version: 1,
    }),
  );
  assert.equal(db.get(id).context, "");
});

test("reported sending is never proof of receipt, and missed requests can be reviewed", (t) => {
  const { db, id } = setup(t);
  for (const [text, state] of [
    ["I sent the letter through your portal.", "Reported sent"],
    ["We cannot send anything in writing.", "Unavailable"],
    ["Goodbye.", "Not requested"],
  ]) {
    const log = db.begin(id, "phone", true);
    log.turn("1", "Billing", text);
    log.finish("Done");
    const f = db.get(id).calls[0].followUp!;
    assert.equal(f.state, state);
    assert.throws(() =>
      db.review(id, { ...f, state: "Received", call: log.call.id }),
    );
  }
});
