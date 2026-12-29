import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Calls } from "./call.ts";
import { History } from "./history.ts";
import { desk } from "./desk.ts";
const sample = {
  service: "2025-02-01",
  originalPaid: "800.12",
  newPaid: "0",
  originalShare: "200",
  newShare: "200",
  paid: "200",
  bill: "800.12",
};
test("reviewed Aetna figures stay case-local and excluded from phone memory", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "eob-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const db = new History(dir, key);
  const c = db.create("A"),
    other = db.create("B");
  const calls = new Calls(
    "key",
    async () => assert.fail(),
    async () => {},
  );
  const save = (figures: unknown, reviewed = true) =>
    desk(db, calls, "", "/aetna", "key", { id: c.id, figures, reviewed });
  assert.notEqual((await save(sample, false)).code, 200);
  assert.equal((await save(sample)).code, 200);
  const saved = new History(dir, key).get(c.id);
  assert.equal(saved.aetna?.bill, "800.12");
  assert.equal(saved.context, "");
  assert.ok(!db.get(other.id).aetna);
  assert.notEqual((await save({ ...sample, password: "secret" })).code, 200);
  assert.notEqual((await save({ ...sample, bill: "1e5" })).code, 200);
  assert.equal((await save(null)).code, 200);
  assert.ok(!db.get(c.id).aetna);
});
