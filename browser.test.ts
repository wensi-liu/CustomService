import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
test(
  "local owner can simulate and stop without paid credentials",
  { timeout: 45000 },
  async (t) => {
    const child = spawn(process.execPath, ["server.ts"], { env: {} });
    t.after(() => {
      child.kill();
    });
    const [line] = await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(() => {
        throw Error("Cannot start on port 3210");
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
    await page.goto("http://127.0.0.1:3210/");
    await page.fill("#key", key);
    await page.click("#unlock");
    await page.waitForSelector("#simulate");
    assert.ok(await page.isDisabled("#dial"));
    await page.click("#simulate");
    await page.getByText("Simulating", { exact: true }).waitFor();
    await page.click("#stop");
    await page.getByText("Ended", { exact: true }).waitFor();
  },
);
