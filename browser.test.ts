import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
test(
  "local owner can simulate and stop without paid credentials",
  { timeout: 45000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "desk-browser-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const child = spawn(process.execPath, ["server.ts"], {
      env: { DESK_TEST_ROOT: dir },
    });
    t.after(() => {
      child.kill();
    });
    const [line] = await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(() => {
        throw Error("Cannot start on port 43210");
      }),
    ]);
    const key = line.toString().match(/[a-f0-9]{48}/)?.[0];
    assert.ok(key);
    const browser = await chromium.launch(
      process.platform === "darwin" ? { channel: "chrome" } : {},
    );
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.goto("http://127.0.0.1:43210/");
    await page.fill("#key", key);
    await page.click("#unlock");
    await page.waitForSelector("#simulate");
    assert.ok(await page.isDisabled("#dial"));
    await page.click("#simulate");
    await page.getByText("Simulating", { exact: true }).waitFor();
    await page.locator("#script").getByText(/H123/).waitFor({ timeout: 8000 });
    await page.click("#stop");
    await page.locator("#status").filter({ hasText: "Ended" }).waitFor();
    await page.locator("#history summary").first().click();
    await page
      .locator("#history")
      .getByText(/AI assistant/)
      .first()
      .waitFor();
    await page.fill("#search", "What was the reference number?");
    await page
      .locator("#matches a")
      .filter({ hasText: "H123" })
      .first()
      .waitFor();
    await page.fill("#search", "");
    await page.click("#simulate");
    await page
      .locator("#script")
      .filter({ hasText: "following up on reference H123" })
      .waitFor({ timeout: 8000 });
    await page.click("#stop");
    await page.locator("#status").filter({ hasText: "Ended" }).waitFor();
    await page.fill("#note", "Follow up on H456");
    await page.click("#save");
    await page.locator("#brief").getByText(/H456/).waitFor();
    await page.click("#new");
    await page.fill("#newName", "Another case");
    await page.click("#create");
    await page.waitForFunction(
      () =>
        document.querySelector("#cases option:checked")?.textContent ===
        "Another case",
    );
    assert.doesNotMatch(await page.innerText("#brief"), /H456/);
  },
);
