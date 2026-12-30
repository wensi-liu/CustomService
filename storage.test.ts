import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { macKey } from "./storage.ts";

// Opt in: this writes to the login Keychain and can prompt for access, which
// would hang an unattended run. CI runs it on macOS with KEYCHAIN_TEST=1.
const enabled = process.platform === "darwin" && !!process.env.KEYCHAIN_TEST;

test(
  "the Keychain holds one stable history key per service",
  { skip: enabled ? false : "set KEYCHAIN_TEST=1 on macOS" },
  (t) => {
    const parent = mkdtempSync(join(tmpdir(), "keychain-"));
    // A key is generated only for a history that does not exist yet.
    const root = join(parent, "cases");
    const used: string[] = [];
    const service = () => {
      const name = "CustomService.selftest." + randomUUID();
      used.push(name);
      return name;
    };
    t.after(() => {
      rmSync(parent, { recursive: true, force: true });
      for (const name of used)
        spawnSync("/usr/bin/security", [
          "delete-generic-password",
          "-s",
          name,
          "-a",
          "owner",
        ]);
    });
    const mine = service();
    const created = macKey(root, mine);
    assert.equal(created.length, 32);
    assert.deepEqual(macKey(root, mine), created);
    assert.notDeepEqual(macKey(root, service()), created);
  },
);

test("a missing key is never silently replaced for an existing history", (t) => {
  const root = mkdtempSync(join(tmpdir(), "keychain-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (process.platform !== "darwin")
    return assert.throws(() => macKey(root), /macOS Keychain/);
  // The root exists, so no key is generated: encrypted cases stay readable
  // only with the original key.
  assert.throws(
    () => macKey(root, "CustomService.selftest." + randomUUID()),
    /Cannot unlock call history/,
  );
});
