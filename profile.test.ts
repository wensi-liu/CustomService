import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { Profile } from "./profile.ts";
import { History } from "./history.ts";
import { Calls, bridge, seconds } from "./call.ts";
import { desk } from "./desk.ts";
import { model, quoteFor } from "./pricing.ts";
const pass = "test-only-long-passphrase";
const data = {
  name: "Synthetic Olive",
  dob: "1985-06-07",
  ssn: "000123456",
  organizations: [
    { organization: "North", account: "ABC12" },
    { organization: "West", member: "W23" },
  ],
};
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "private-profile-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = randomBytes(32),
    file = join(dir, "profile.enc");
  const p = new Profile(file, key);
  p.save(pass, data, "");
  return { p, key, file, dir };
}
test("encrypted profile survives restart, reauth, revisions and deletion", (t) => {
  const { file, key, p } = setup(t);
  assert.ok(!readFileSync(file).includes(data.name));
  const restored = new Profile(file, key);
  assert.throws(() => restored.reveal("bad"));
  const summary = restored.summary();
  assert.doesNotMatch(JSON.stringify(summary), /Olive|3456|ABC12|W23/);
  assert.equal(restored.reveal(pass).ssn, data.ssn);
  assert.throws(() => restored.save(pass, data, "stale"));
  restored.save(pass, { ...data, name: "Changed" }, summary.version);
  assert.equal(p.reveal(pass).name, "Changed");
  assert.throws(() => p.remove("bad"));
  p.remove(pass);
  assert.equal(p.summary().version, "");
  assert.throws(() => p.reveal(pass));
});
test("one-use permission binds case, owner number, organization and revision", (t) => {
  const { p } = setup(t);
  const choice = {
    id: "case",
    version: p.summary().version,
    org: 0,
    fields: ["dob", "account", "last4"],
  };
  assert.throws(() => p.review(pass, "owner", { ...choice, fields: ["ssn"] }));
  assert.throws(() =>
    p.review(pass, "owner", { ...choice, fields: ["member"] }),
  );
  assert.throws(() => p.review(pass, "owner", { ...choice, introduce: true }));
  const ticket = () => p.review(pass, "owner", choice);
  assert.throws(() => p.consume(ticket(), "other", "case"));
  assert.throws(() => p.consume(ticket(), "owner", "wrong"));
  const id = ticket();
  const snap = p.consume(id, "owner", "case");
  assert.deepEqual(snap.fields, {
    dob: data.dob,
    account: "ABC12",
    last4: "3456",
  });
  assert.throws(() => p.consume(id, "owner", "case"));
  const old = ticket();
  p.remove(pass);
  assert.throws(() => p.consume(old, "owner", "case"));
});
test("only permitted values reach session and only field names persist", async (t) => {
  const { dir, key, p } = setup(t);
  const db = new History(join(dir, "cases"), key),
    c = db.create("Demo");
  const calls = new Calls(
    "auth",
    async () => "CA123",
    async () => {},
  );
  t.after(() => calls.stop());
  const ticket = p.review(pass, "owner", {
    id: c.id,
    version: p.summary().version,
    org: 0,
    fields: ["name"],
    introduce: true,
  });
  const start = () =>
    desk(
      db,
      calls,
      "owner",
      "/confirm-test",
      "auth",
      {
        id: c.id,
        confirm: true,
        context: "",
        consent: true,
        ticket,
        quote: quoteFor(model, seconds, "owner").id,
      },
      p,
    );
  assert.equal((await start()).code, 201);
  const ai: any[] = [];
  const journal = calls.journal!;
  const session = bridge(
    "test",
    (m) => ai.push(m),
    () => {},
    journal,
  );
  assert.doesNotMatch(JSON.stringify(ai), /Synthetic Olive/);
  session.ai({ type: "session.updated" });
  assert.match(
    ai.at(-1).response.instructions,
    /calling on behalf of Synthetic Olive/,
  );
  assert.doesNotMatch(
    ai.at(-1).response.instructions,
    /AI assistant|I am Synthetic Olive/,
  );
  assert.match(ai.at(-1).response.instructions, /transcribed/);
  session.ai({ type: "session.updated" });
  assert.equal(ai.filter((x) => x.type === "response.create").length, 1);
  session.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "verify",
    transcript: "Can you verify your name?",
  });
  assert.match(JSON.stringify(ai), /Synthetic Olive/);
  assert.doesNotMatch(JSON.stringify(ai), /1985|3456|ABC12|W23/);
  journal.turn(
    "t",
    "Billing",
    "Synthetic Olive, member W23, zero zero zero one two three four five six",
  );
  await calls.stop();
  const saved = JSON.stringify(db.get(c.id));
  assert.doesNotMatch(saved, /Synthetic Olive|W23|three four/);
  assert.match(saved, /"name"\]/);
  assert.ok(!JSON.stringify(journal.identity).includes("Olive"));
  assert.notEqual((await start()).code, 201);
});
test("profile routes enforce auth, active lock and prevent unapproved memory leaks", async (t) => {
  const { dir, key, p } = setup(t);
  const db = new History(join(dir, "cases"), key),
    c = db.create("rehearsal");
  const calls = new Calls(
    "owner",
    async () => "CA",
    async () => {},
  );
  t.after(() => calls.stop());
  const post = (path: string, body: any) =>
    desk(db, calls, "test", path, "owner", body, p);
  assert.equal(
    (await desk(db, calls, "test", "/profile/reveal", "bad", { pass }, p)).code,
    401,
  );
  assert.equal((await post("/profile/reveal", { pass: "wrong" })).code, 403);
  await post("/note", { id: c.id, note: "name Synthetic Olive and ABC12" });
  assert.doesNotMatch(db.get(c.id).context, /Olive|ABC12/);
  await post("/simulate", { id: c.id });
  assert.equal((await post("/profile/delete", { pass })).code, 409);
  assert.deepEqual(calls.journal!.identity, {});
});
test("expired permission is unusable", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { p } = setup(t);
  const grant = p.review(pass, "owner", {
    id: "X",
    org: -1,
    fields: ["last4"],
    version: p.summary().version,
  });
  t.mock.timers.tick(61000);
  assert.throws(() => p.consume(grant, "owner", "X"));
});
test("spoken and reformatted dates, SSNs and identifiers are redacted", (t) => {
  const { p } = setup(t);
  const filter = p.filter();
  for (const sample of [
    "June 7th, 1985",
    "6/7/1985",
    "06-07-1985",
    "000-12-3456",
    "a b c 1 2",
    "Olive",
  ]) {
    assert.ok(!filter(sample).match(/1985|3456|olive|a b c/i));
  }
});
test("no real SSNs in the rehearsal profile", (t) => {
  const { p } = setup(t);
  assert.throws(() =>
    p.save(pass, { ...data, ssn: "123456789" }, p.summary().version),
  );
});
