import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { History } from "./history.ts";

export function macKey(
  root: string,
  service = "CustomService.test-history.v1",
) {
  if (process.platform !== "darwin")
    throw Error("Use macOS Keychain for call history");
  const args = ["-s", service, "-a", "owner"];
  const read = () =>
    spawnSync("/usr/bin/security", ["find-generic-password", ...args, "-w"], {
      encoding: "utf8",
    });
  let result = read();
  if (result.status === 44 && !existsSync(root)) {
    // Interactive input keeps generated key material out of the process arguments.
    const input =
      "add-generic-password " +
      args.join(" ") +
      " -w " +
      randomBytes(32).toString("hex") +
      "\n";
    spawnSync("/usr/bin/security", ["-i"], { input });
    result = read();
  }
  if (result.status !== 0 || !/^[a-f0-9]{64}$/.test(result.stdout.trim()))
    throw Error("Cannot unlock call history. Check the login Keychain.");
  return Buffer.from(result.stdout.trim(), "hex");
}
export function openHistory() {
  const temp = process.env.DESK_TEST_ROOT;
  if (temp) return new History(join(temp, "cases"), randomBytes(32));
  const root = join(
    homedir(),
    "Library",
    "Application Support",
    "CustomService",
    "rehearsal",
    "cases",
  );
  return new History(root, macKey(root));
}
