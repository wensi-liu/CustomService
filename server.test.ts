import test from "node:test";
import assert from "node:assert/strict";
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
