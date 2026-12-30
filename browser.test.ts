import { PDFDocument } from "pdf-lib";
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
    // Installed Chrome locally on macOS; the bundled build everywhere in CI.
    const browser = await chromium.launch(
      process.platform === "darwin" && !process.env.CI
        ? { channel: "chrome" }
        : {},
    );
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.goto("http://127.0.0.1:43210/");
    await page.fill("#key", key);
    await page.click("#unlock");
    await page.waitForSelector("#simulate");
    assert.ok(await page.isDisabled("#dial"));
    await page.click("#editCase");
    await page.selectOption("#phase", "Waiting");
    await page.fill("#disputed", "80");
    await page.fill("#recovered", "20");
    await page.fill("#due", "2020-01-01");
    await page.selectOption("#kind", "Receipt");
    await page.fill("#entryText", "Synthetic payment");
    await page.setInputFiles("#evidence", {
      name: "receipt.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7 demo"),
    });
    await page.click("#saveCase");
    await page.waitForSelector("#caseDialog", { state: "hidden" });
    assert.match(await page.innerText("#overview"), /Waiting.*Overdue/s);
    assert.match(await page.innerText("#timeline"), /Synthetic payment/);
    assert.doesNotMatch(await page.innerText("#brief"), /Synthetic payment/);
    const download = page.waitForEvent("download");
    await page.click("#timeline .download");
    assert.equal((await download).suggestedFilename(), "Receipt.pdf");
    await page.click("#editCase");
    await page.fill("#entryText", "Review R42");
    await page.check("#useSummary");
    await page.click("#saveCase");
    await page.waitForSelector("#caseDialog", { state: "hidden" });
    assert.match(await page.innerText("#brief"), /Review R42/);
    await page.locator("#timeline .toggle").first().click();
    await page.waitForFunction(
      () =>
        !document.querySelector("#brief")?.textContent?.includes("Review R42"),
    );
    assert.match(await page.innerText("#timeline"), /Review R42/);
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .locator("#timeline .turn")
      .filter({ hasText: "Synthetic payment" })
      .getByText("Remove", { exact: true })
      .click();
    await page.waitForSelector("#timeline .download", { state: "detached" });
    const portal = page.locator("#aetnaLogin");
    assert.equal(
      await portal.getAttribute("href"),
      "https://www.aetna.com/about-us/login.html",
    );
    await page.click("#aetnaOpen");
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage();
    sheet.drawText("Plan paid: $800.12", { y: 700 });
    sheet.drawText("You owe: $200.00", { y: 650 });
    sheet.drawText("PRIVATE-FIXTURE", { y: 600 });
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.postData()) requests.push(r.postData()!);
    });
    const originalBytes = Buffer.from(await pdf.save());
    await page.setInputFiles("#originalPdf", {
      name: "private.pdf",
      mimeType: "application/pdf",
      buffer: originalBytes,
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>("#originalPaid")?.value ===
        "800.12",
      null,
      { timeout: 10000 },
    );
    assert.equal(await page.inputValue("#originalShare"), "200.00");
    await page
      .locator("#aetnaDiff")
      .filter({ hasText: "revised EOB is available" })
      .waitFor();
    await page.setInputFiles("#newPdf", {
      name: "other.pdf",
      mimeType: "application/pdf",
      buffer: originalBytes,
    });
    await page.locator("#newHint").filter({ hasText: "same PDF" }).waitFor();
    assert.equal(await page.inputValue("#newPaid"), "");
    pdf.addPage().drawText("Plan paid: $12.00", { y: 500 });
    await page.setInputFiles("#newPdf", {
      name: "multiple.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await pdf.save()),
    });
    await page
      .locator("#newHint")
      .filter({ hasText: "multiple matches" })
      .waitFor();
    assert.equal(await page.inputValue("#newPaid"), "");
    await page.fill("#newPaid", "0");
    await page.fill("#newShare", "200");
    await page.fill("#paid", "200");
    await page.fill("#bill", "800.12");
    await page.locator("#aetnaDiff").filter({ hasText: "$800.12" }).waitFor();
    assert.match(await page.innerText("#aetnaDiff"), /\$800.12 above/);
    assert.ok(await page.isDisabled("#saveEob"));
    await page.check("#reviewed");
    await page.click("#saveEob");
    await page.waitForSelector("#aetnaDialog", { state: "hidden" });
    assert.ok(
      requests.every(
        (x) =>
          !x.includes("PRIVATE-FIXTURE") &&
          !x.includes("private.pdf") &&
          !x.includes("JVBER"),
      ),
    );
    await page.click("#aetnaOpen");
    assert.equal(await page.inputValue("#bill"), "800.12");
    await page.click("#closeEob");
    await page.click("#aetnaOpen");
    for (const [stage, date] of [
      ["original", "1/5/25"],
      ["new", "2/5/25"],
    ]) {
      const table = await PDFDocument.create();
      const pageOne = table.addPage();
      for (let i = 0; i < 2; i++) {
        pageOne.drawText(
          "Claim ID: SAMPLE" +
            i +
            " Received 3/10/25 Amount billed Your share " +
            date,
          { y: 700 - i * 150, size: 10 },
        );
        pageOne.drawText(
          "Totals: 100.00 70.00 0.00 0.00 70.00 60.00 10.00 $10.00",
          { y: 675 - i * 150, size: 10 },
        );
      }
      await page.setInputFiles("#" + stage + "Pdf", {
        name: "sample.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(await table.save()),
      });
      await page.selectOption("#" + stage + "Claim", "1");
      assert.equal(await page.inputValue("#" + stage + "Paid"), "60.00");
    }
    await page.check("#reviewed");
    assert.match(await page.innerText("#aetnaDiff"), /different service dates/);
    assert.ok(await page.isDisabled("#saveEob"));
    await page.click("#closeEob");
    const password = "synthetic-test-passphrase";
    await page.click("#manageProfile");
    await page.fill("#pf-name", "Olive Tester");
    await page.fill("#pf-last4", "0456");
    await page.click("#addOrg");
    await page.fill("[name=organization]", "Clinic north");
    await page.fill("[name=account]", "H732");
    await page.fill("#profilePass", password);
    await page.click("#saveProfile");
    await page.waitForSelector("#share-name");
    assert.doesNotMatch(await page.innerText("body"), /Olive Tester|0456|H732/);
    assert.ok(await page.isDisabled("#introduce"));
    await page.check("#share-name");
    await page.check("#introduce");
    await page.uncheck("#share-name");
    assert.ok(await page.isDisabled("#introduce"));
    assert.equal(await page.isChecked("#introduce"), false);
    await page.check("#share-name");
    await page.click("#manageProfile");
    await page.fill("#profilePass", password);
    await page.click("#revealProfile");
    await page.waitForSelector("#pf-name");
    assert.equal(await page.inputValue("#pf-name"), "Olive Tester");
    await page.fill("#pf-name", "Olive Updated");
    await page.click("#saveProfile");
    await page.waitForSelector("#profileDialog", { state: "hidden" });
    assert.equal(await page.isChecked("#share-name"), false);
    await page.click("#simulate");
    await page.getByText("Simulating", { exact: true }).waitFor();
    // Between two turns of a running call the dashboard polls /status several
    // times. None of them may reload the archive; transitions are excluded
    // from the window deliberately, since those do refetch once.
    await page
      .locator("#script")
      .getByText(/AI assistant/)
      .waitFor({ timeout: 8000 });
    let reloads = 0;
    const count = (r: { url(): string }) => {
      if (new URL(r.url()).pathname === "/history") reloads++;
    };
    page.on("request", count);
    await page.locator("#script").getByText(/H123/).waitFor({ timeout: 8000 });
    page.off("request", count);
    assert.equal(reloads, 0, "history reloaded mid-call");
    await page.click("#stop");
    await page.locator("#status").filter({ hasText: "Ended" }).waitFor();
    await page.click("#replies .reviewReply");
    assert.equal(await page.inputValue("#replyReference"), "H123");
    await page.selectOption("#replyState", "Promised");
    await page.selectOption("#replyChannel", "Email");
    await page.fill("#replyDue", "2020-01-03");
    await page.click("#saveReply");
    await page.locator("#replies").filter({ hasText: "Overdue" }).waitFor();
    await page.click("#replies .receiveReply");
    assert.ok(await page.isDisabled("#useSummary"));
    await page.fill("#entryText", "Synthetic reply received");
    await page.click("#saveCase");
    await page.locator("#replies").filter({ hasText: "Received" }).waitFor();
    assert.doesNotMatch(await page.innerText("#brief"), /Synthetic reply/);
    await page.locator("#history > details > summary").first().click();
    // Scope to the transcript: the context audit panel quotes the same turns.
    await page
      .locator("#history .turn .text")
      .filter({ hasText: /AI assistant/ })
      .first()
      .waitFor();
    await page.locator("#history .audit summary").first().click();
    assert.match(
      await page.locator("#history .audit").first().innerText(),
      /After call[\s\S]*H123/,
    );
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
    // Approval carries the quote that was on screen when the review opened,
    // even if a later poll replaces it. No provider or server call is made.
    const quotes = [
      { id: "first", text: "Test line · estimated $1.23" },
      { id: "second", text: "Test line · estimated $4.56" },
    ];
    let quote = quotes[0];
    const idle = { status: "Ready", active: false, started: 0, seconds: 300 };
    await page.route("**/status", (r) =>
      new URL(r.request().url()).pathname === "/status"
        ? r.fulfill({
            json: {
              ...idle,
              to: "Test line",
              quote,
              quotes: {
                "gpt-realtime-2.1-mini": quote,
                "gpt-realtime-2.1": { id: "full", text: "Full quote" },
                "gpt-live-1.2": { id: "live", text: "Live quote" },
              },
            },
          })
        : r.continue(),
    );
    await page.route("**/profile/review", (r) =>
      r.fulfill({ json: { code: 200, ticket: "ticket" } }),
    );
    const confirmed: string[] = [];
    await page.route("**/confirm-test", (r) => {
      confirmed.push(r.request().postDataJSON().quote);
      return r.fulfill({ status: 409, json: idle });
    });
    const shows = (text: string) =>
      page.locator("#quote").filter({ hasText: text }).waitFor();
    await shows("$1.23");
    await page.selectOption("#voiceModel", "gpt-realtime-2.1");
    await shows("Full quote");
    await page.selectOption("#voiceModel", "gpt-live-1.2");
    await shows("Live quote");
    assert.ok(await page.isVisible("#liveHint"));
    await page.selectOption("#voiceModel", "gpt-realtime-2.1-mini");
    await shows("$1.23");
    await page.check("#share-name");
    await page.click("#dial");
    assert.match(await page.innerText("#reviewText"), /\$1\.23/);
    quote = quotes[1];
    await shows("$4.56");
    await page.fill("#approvePass", password);
    const sent = page.waitForResponse("**/confirm-test");
    await page.click("#approveCall");
    await sent;
    assert.deepEqual(confirmed, ["first"]);
    await page.unrouteAll({ behavior: "wait" });
    await page.locator("#quote").filter({ hasText: "disabled" }).waitFor();
    await page.click("#manageProfile");
    await page.fill("#profilePass", password);
    page.once("dialog", (d) => d.accept());
    await page.click("#deleteProfile");
    await page.waitForSelector("#profileDialog", { state: "hidden" });
    assert.equal(await page.locator("#share-name").count(), 0);
    assert.equal(await page.locator("#cases option").count(), 2);
    await page.check("#menuMode");
    await page.click("#simulate");
    await page
      .locator("#menuStatus")
      .filter({ hasText: /Key 2.*On hold.*Representative/ })
      .waitFor({ timeout: 10000 });
    await page.click("#stop");
    await page.locator("#status").filter({ hasText: "Ended" }).waitFor();
    assert.equal(await page.isChecked("#menuMode"), false);
  },
);
