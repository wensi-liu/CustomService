import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { History } from "./history.ts";
import { Calls, sameKey } from "./call.ts";
import { control, signed } from "./web.ts";
import twilio from "twilio";
test("public stream rejects unsigned or changed paths", () => {
  const url = "https://example.org/media/test";
  const sig = twilio.getExpectedTwilioSignature("secret", url, {});
  assert.ok(signed("secret", url, sig));
  assert.ok(!signed("secret", url + "2", sig));
  assert.ok(!signed("secret", url, ""));
});
test("owner key comparison resists length and prefix probing", () => {
  assert.ok(sameKey("a9f3", "a9f3"));
  assert.ok(!sameKey("a9f3", "a9f30"));
  assert.ok(!sameKey("a9f30", "a9f3"));
  assert.ok(!sameKey("a9f3", "b9f3"));
  assert.ok(!sameKey("", ""));
  assert.ok(!sameKey("a9f3", ""));
});
test("browser controls require owner and bound destination", async () => {
  const calls = new Calls(
    "key",
    async () => "CA2",
    async () => {},
  );
  const action = (path: string, key = "key") =>
    control(calls, "+15555550100", path, key);
  assert.equal((await action("/start", "")).code, 401);
  assert.equal((await action("/start?to=123")).code, 404);
  assert.equal((await action("/confirm-test")).code, 201);
  assert.equal((await action("/stop", "bad")).code, 401);
  assert.equal((await action("/stop")).code, 200);
});
test("status carries the live attempt so the dashboard stops refetching history", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "status-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32));
  const id = db.create("Demo").id;
  db.note(id, "Owner objective for the audit snapshot");
  const calls = new Calls(
    "key",
    async () => "CA",
    async () => {},
  );
  const idle = await control(calls, "+15555550100", "/status", "key");
  assert.equal(idle.attempt, undefined);
  const log = (calls.journal = db.begin(id, "phone", true));
  log.turn("1", "Billing", "Reference R7");
  const live = await control(calls, "+15555550100", "/status", "key");
  assert.equal(live.case, id);
  assert.equal(live.attempt!.turns[0].text, "Reference R7");
  assert.equal(live.attempt!.audit, undefined);
  assert.doesNotMatch(JSON.stringify(live), /Owner objective/);
  log.finish("Ended");
  assert.equal(
    (await control(calls, "+15555550100", "/status", "key")).attempt,
    undefined,
  );
});
test("accept Twilio stream URL forms only for the expected endpoint", () => {
  const url = "https://example.org/media/test";
  for (const scheme of ["https:", "wss:"]) {
    for (const tail of ["", "/"]) {
      const sig = twilio.getExpectedTwilioSignature(
        "secret",
        url.replace("https:", scheme) + tail,
        {},
      );
      assert.ok(signed("secret", url, sig));
      assert.ok(!signed("secret", url + "2", sig));
    }
  }
});
