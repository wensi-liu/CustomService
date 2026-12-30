/**
 * Every dashboard control is reached by id. A missing or mistyped element is a
 * markup bug, so it fails at once with the id instead of later as undefined.
 * @template {HTMLElement} T
 * @param {string} id
 * @param {...(new () => T)} types
 * @returns {T}
 */
function find(id, ...types) {
  const x = document.getElementById(id);
  for (const type of types) if (x instanceof type) return x;
  throw Error("Missing or unexpected element #" + id);
}
/** @param {string} id */
const el = (id) => find(id, HTMLElement);
/** @param {string} id */
const input = (id) => find(id, HTMLInputElement);
/** @param {string} id */
const button = (id) => find(id, HTMLButtonElement);
/** @param {string} id */
const select = (id) => find(id, HTMLSelectElement);
/** @param {string} id */
const area = (id) => find(id, HTMLTextAreaElement);
/** @param {string} id */
const form = (id) => find(id, HTMLFormElement);
/** @param {string} id */
const dialog = (id) => find(id, HTMLDialogElement);
/** @typedef {HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement} Control */
/** @type {(new () => Control)[]} */
const controls = [
  HTMLInputElement,
  HTMLButtonElement,
  HTMLSelectElement,
  HTMLTextAreaElement,
];
/**
 * Any control that can be disabled.
 * @param {string} id
 */
const control = (id) => find(id, ...controls);
let key = "",
  busy = false;
let list = [],
  active = false,
  selected = "",
  loaded = false;
const current = () => list.find((c) => c.id === selected);
function node(tag, text, cls = "") {
  const x = document.createElement(tag);
  x.textContent = text;
  x.className = cls;
  return x;
}
async function api(path, body = {}) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "X-Owner": key },
    body: JSON.stringify(body),
  });
  if (r.status === 401) throw Error("Check the temporary owner key.");
  const result = await r.json();
  if (!r.ok && !result.status)
    throw Error(
      result.error ||
        "Unable to complete that action. Refresh to check the latest case.",
    );
  return result;
}
function render() {
  const target = el("history"),
    q = input("search").value.trim().toLowerCase();
  const expanded = new Set(
    [...target.querySelectorAll("details[open]")].map((x) => x.id),
  );
  target.replaceChildren();
  const matches = el("matches");
  matches.replaceChildren();
  const question = q.endsWith("?");
  const terms = question
    ? [
        ...new Set(
          (q.match(/[a-z0-9]+/g) || []).filter(
            (w) =>
              w.length >= 3 &&
              !/^(what|when|how|where|was|the|did|who|and|that|they|said|our|about|with|for|have|number|which|were|does|are|you|this|can|tell)$/.test(
                w,
              ),
          ),
        ),
      ]
    : [q];
  const score = (t) =>
    terms.reduce((n, w) => n + Number(t.text.toLowerCase().includes(w)), 0);
  const hits = [];
  const entries = (input("all").checked ? list : [current()])
    .flatMap((c) => c.calls.map((call) => ({ call, c })))
    .sort((a, b) => b.call.started - a.call.started);
  let sum = 0,
    count = 0;
  for (const { call: x, c } of entries) {
    if (q && !x.turns.some(score)) continue;
    const u = x.usage,
      sim = x.mode === "simulation";
    const duration = Math.ceil(
      ((x.ended || Date.now()) - (x.connected || x.started)) / 1000,
    );
    const voice = x.estimate.twilio ?? 0,
      detection = x.estimate.detection ?? 0,
      ai = x.estimate.openai ?? 0;
    sum += voice + detection + ai;
    count++;
    const d = node("details", "");
    d.id = "call-" + x.id;
    d.open = expanded.has(d.id) || !!q;
    d.append(
      node(
        "summary",
        c.name +
          " · " +
          (sim ? "Simulation" : "Phone") +
          " · " +
          new Date(x.started).toLocaleString() +
          " · " +
          x.status,
      ),
    );
    d.append(
      node(
        "p",
        x.id.slice(0, 8) +
          " · " +
          duration +
          "s · " +
          (sim
            ? "Free"
            : "Twilio " +
              (voice ? "~$" + voice.toFixed(4) : "unknown") +
              (x.answerDetection
                ? " · Answer detection " +
                  (detection ? "~$" + detection.toFixed(4) : "unknown")
                : "") +
              " · OpenAI " +
              (x.estimate.openai != null ? "~$" + ai.toFixed(4) : "unknown") +
              " · " +
              (x.liveStarted
                ? Math.ceil(
                    ((x.liveEnded ?? x.updated) - x.liveStarted) / 1000,
                  ) + "s active audio"
                : u.input + " input / " + u.output + " output tokens")),
        "muted",
      ),
    );
    if (x.model) d.append(node("p", x.model, "muted"));
    if (x.latency?.count)
      d.append(
        node(
          "p",
          "Reply latency · " +
            (x.latency.total / x.latency.count / 1000).toFixed(1) +
            "s average over " +
            x.latency.count +
            " replies · " +
            (x.latency.max / 1000).toFixed(1) +
            "s slowest",
          "muted",
        ),
      );
    const audit = node("details", "", "audit");
    audit.id = "audit-" + x.id;
    audit.open = expanded.has(audit.id);
    const a = x.audit;
    audit.append(
      node("summary", "Context audit · " + (a?.scope ?? "historical")),
    );
    if (a?.loaded)
      audit.append(
        node(
          "p",
          "Voice model confirmed instructions · " +
            new Date(a.loaded).toLocaleString(),
        ),
      );
    for (const [label, m] of [
      ["Before call", a?.before],
      ["After call", a?.after],
    ]) {
      audit.append(node("strong", label));
      const body = node(
        "p",
        m
          ? [m.status, m.next, ...m.issues, m.text].join("\n")
          : x.ended
            ? "Historical snapshot unavailable"
            : "Pending",
      );
      body.style.whiteSpace = "pre-wrap";
      body.style.overflowWrap = "anywhere";
      audit.append(body);
    }
    for (const r of a?.reviews ?? []) {
      audit.append(
        node(
          "strong",
          "Checkpoint · " +
            new Date(r.at).toLocaleString() +
            (r.previous ? " · previous " + r.previous.slice(0, 8) : ""),
        ),
        node("p", r.text),
      );
    }
    if (x.answer)
      d.append(
        node(
          "p",
          "Answered by · " +
            ({ human: "person", conflict: "person, then machine" }[x.answer] ??
              x.answer) +
            " · Twilio detection",
          "muted",
        ),
      );
    if (x.navigation) d.append(node("p", x.navigation.join(" → "), "muted"));
    if (x.approvedFields?.length)
      d.append(
        node(
          "p",
          "Approved for this attempt · " +
            x.approvedFields.map((f) => labels[f]).join(", "),
          "muted",
        ),
      );
    if (x.gaps.length) d.append(node("p", x.gaps.join(" · "), "muted"));
    d.append(node("b", "SUMMARY"));
    if (!x.summary)
      d.append(node("p", "No completed billing reply summarized."));
    for (const line of x.summary.split("\n").filter(Boolean)) {
      const a = node("a", line, "text");
      a.href = "#" + d.id + "-" + line.match(/^#(\d+)/)?.[1];
      d.append(a, node("br", ""));
    }
    x.turns.forEach((t, i) => {
      const block = node(
        "div",
        "",
        t.speaker === "Billing" ? "turn billing" : "turn",
      );
      block.id = d.id + "-" + (i + 1);
      if (question && score(t))
        hits.push({
          id: block.id,
          score: score(t),
          speaker: t.speaker,
          text:
            c.name +
            " · " +
            (sim ? "Simulation" : "Phone") +
            " · " +
            x.id.slice(0, 8) +
            " #" +
            (i + 1) +
            " · " +
            t.speaker +
            " — " +
            t.text,
        });
      block.append(
        node(
          "span",
          "#" +
            (i + 1) +
            " · " +
            t.speaker +
            " · " +
            new Date(t.at).toLocaleTimeString(),
        ),
        node("div", t.text, "text"),
      );
      if (q && t.text.toLowerCase().includes(q))
        block.style.border = "2px solid #ae7917";
      d.append(block);
    });
    d.append(audit);
    const download = node("button", "Export transcript", "light");
    download.onclick = () => {
      if (
        !confirm("Export an unencrypted copy of this transcript to Downloads?")
      )
        return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify(
              { started: x.started, gaps: x.gaps, turns: x.turns },
              null,
              2,
            ),
          ],
          { type: "application/json" },
        ),
      );
      a.download = x.id + ".json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    d.append(download);
    target.append(d);
  }
  if (question) {
    matches.append(
      node(
        "small",
        hits.length
          ? "Closest transcript excerpts · matched locally by keyword"
          : "No matching evidence. Try a specific phrase.",
      ),
    );
    for (const hit of hits
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.speaker === "Billing") - Number(a.speaker === "Billing"),
      )
      .slice(0, 3)) {
      const a = node("a", hit.text, "text");
      a.href = "#" + hit.id;
      matches.append(node("br", ""), a);
    }
  }
  el("total").textContent = count
    ? count + " attempts · estimated known costs $" + sum.toFixed(4)
    : "No matching calls yet.";
}
const amounts = [
  "originalPaid",
  "originalShare",
  "newPaid",
  "newShare",
  "paid",
  "bill",
];
const eobFields = ["service", ...amounts];
let editingCase,
  reading = 0;
function eobStatus() {
  el("eobStatus").textContent = current()?.aetna
    ? "Reviewed figures saved locally" +
      (current().aetna.service ? " · " + current().aetna.service : "")
    : "Manual sign-in · No automatic account access";
}
function tableClaims(text, page) {
  const rows = [];
  for (const claim of text.split(/\bclaim\s+id\b/i).slice(1)) {
    const [header, totals] = claim.split(/\btotals\s*:/i);
    if (!totals || !/amount\s+billed/i.test(header)) continue;
    const dates = [
      ...new Set(
        header
          .split(/amount\s+billed/i)
          .at(-1)
          .match(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g),
      ),
    ];
    if (dates.length !== 1) continue;
    const [m, d, y] = dates[0].split("/");
    const date =
      (y.length === 2 ? "20" + y : y) +
      "-" +
      m.padStart(2, "0") +
      "-" +
      d.padStart(2, "0");
    if (
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      continue;
    const values = totals.trim().split(/\s+/).slice(0, 8);
    if (
      values.length !== 8 ||
      !values.every((v) => /^\$?[\d,]+\.\d{2}$/.test(v))
    )
      continue;
    const [billed, allowed, copay, deduct, eligible, paid, coinsurance, share] =
      values.map((v) => Math.round(Number(v.replace(/[$,]/g, "")) * 100));
    if (
      eligible !== paid + coinsurance ||
      share !== copay + deduct + coinsurance ||
      allowed !== paid + share
    )
      continue;
    rows.push({ page, date, billed, paid, share });
  }
  return rows;
}
const tables = {};
function setClaims(stage, rows) {
  const menu = select(stage + "Claim");
  tables[stage] = rows;
  menu.hidden = !rows.length;
  menu.replaceChildren(
    new Option("Select one claim…", ""),
    ...rows.map(
      (r, i) =>
        new Option(
          "Page " +
            r.page +
            " · " +
            r.date +
            " · billed $" +
            (r.billed / 100).toFixed(2) +
            " · share $" +
            (r.share / 100).toFixed(2),
          String(i),
        ),
    ),
  );
  menu.onchange = () => {
    const row = rows[menu.value];
    input(stage + "Paid").value = row ? (row.paid / 100).toFixed(2) : "";
    input(stage + "Share").value = row ? (row.share / 100).toFixed(2) : "";
    if (row) input("service").value = row.date;
    input("reviewed").checked = false;
    compare();
  };
}
const fingerprints = new Map();
function loadFigures(values = {}) {
  fingerprints.clear();
  reading++;
  for (const k of eobFields) input(k).value = values[k] ?? "";
  for (const stage of ["original", "new"]) {
    input(stage + "Pdf").value = "";
    el(stage + "Hint").textContent = "";
    setClaims(stage, []);
  }
  el("eobError").textContent = "";
  input("reviewed").checked = false;
  compare();
}
function compare() {
  const v = {},
    lines = [];
  const money = (cents) =>
    (cents / 100).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
    });
  const output = el("aetnaDiff");
  button("saveEob").disabled = true;
  const selectedRows = ["original", "new"]
    .map((stage) => tables[stage]?.[select(stage + "Claim").value])
    .filter(Boolean);
  if (new Set(selectedRows.map((row) => row.date)).size > 1) {
    output.textContent =
      "These claims have different service dates. Review them in separate cases.";
    return;
  }
  if (selectedRows.some((row) => row.date !== input("service").value)) {
    output.textContent = "The service date does not match the selected claim.";
    return;
  }
  for (const k of amounts) {
    const value = input(k).value.trim();
    if (!value) continue;
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(value)) {
      output.textContent =
        "Use positive dollar amounts or zero, with up to two decimal places and no commas.";
      return;
    }
    const [d, f = ""] = value.split(".");
    v[k] = Number(d) * 100 + Number(f.padEnd(2, "0"));
  }
  if (v.originalPaid != null && v.newPaid != null)
    lines.push("Plan payment change: " + money(v.newPaid - v.originalPaid));
  if (v.originalShare != null && v.newShare != null)
    lines.push(
      "Change in your listed share: " + money(v.newShare - v.originalShare),
    );
  if (v.newShare != null && v.paid != null && v.bill != null) {
    const difference = v.bill + v.paid - v.newShare;
    lines.push(
      difference === 0
        ? "The revised share matches your payments plus the hospital balance."
        : "Payments plus balance are " +
            money(Math.abs(difference)) +
            (difference > 0 ? " above" : " below") +
            " the revised share. Ask the hospital to reconcile its ledger.",
    );
  } else
    lines.push(
      "To compare the hospital balance, include the revised share, your payments and the current bill.",
    );
  if (v.newPaid == null && v.newShare == null)
    lines.push("Ask Aetna whether a revised EOB is available.");
  output.textContent = lines.join("\n");
  button("saveEob").disabled =
    !input("reviewed").checked || Object.keys(v).length === 0;
}
for (const k of eobFields)
  input(k).oninput = () => {
    input("reviewed").checked = false;
    compare();
  };
input("reviewed").onchange = compare;
button("aetnaOpen").onclick = () => {
  editingCase = selected;
  el("eobCase").textContent = "Case · " + current().name;
  button("removeEob").hidden = !current().aetna;
  loadFigures(current().aetna);
  dialog("aetnaDialog").showModal();
};
button("eobDemo").onclick = () =>
  loadFigures({
    originalPaid: "800.00",
    newPaid: "0",
    originalShare: "200.00",
    newShare: "200.00",
    bill: "800.00",
    paid: "200.00",
  });
button("closeEob").onclick = () => dialog("aetnaDialog").close();
dialog("aetnaDialog").onclose = () => {
  editingCase = undefined;
  loadFigures();
};
async function saveFigures(figures) {
  try {
    if (!editingCase || editingCase !== selected) return;
    await api("/aetna", {
      id: editingCase,
      reviewed: figures === null || input("reviewed").checked,
      figures,
    });
    current().aetna = figures;
    eobStatus();
    dialog("aetnaDialog").close();
  } catch {
    el("eobError").textContent =
      "Could not save. Check the numbers and date, and end any active call.";
  }
}
button("saveEob").onclick = () =>
  saveFigures(
    Object.fromEntries(eobFields.map((k) => [k, input(k).value.trim()])),
  );
button("removeEob").onclick = () => {
  if (confirm("Remove the saved Aetna figures for this case?"))
    saveFigures(null);
};
const labelsForAmount = {
  Paid: /\b(?:plan paid|paid by (?:your plan|aetna)|aetna paid|we paid)\s*:?\s*\$\s*([\d,]+\.\d{2})(?!\d)/gi,
  Share:
    /\b(?:you owe|you may owe|your share|patient responsibility|member responsibility|amount you owe)\s*:?\s*\$\s*([\d,]+\.\d{2})(?!\d)/gi,
};
for (const stage of ["original", "new"]) {
  const picker = input(stage + "Pdf");
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    const token = reading;
    const hint = el(stage + "Hint");
    setClaims(stage, []);
    hint.textContent = "Reading in your browser…";
    for (const k of Object.keys(labelsForAmount)) input(stage + k).value = "";
    input("reviewed").checked = false;
    compare();
    const pickers = ["originalPdf", "newPdf", "eobDemo", "reviewed"].map(
      control,
    );
    pickers.forEach((x) => (x.disabled = true));
    let task;
    try {
      if (file.size > 15 * 1024 * 1024) throw Error();
      const bytes = await file.arrayBuffer();
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes),
      ).join(",");
      if (token !== reading) return;
      fingerprints.delete(stage);
      if (fingerprints.get(stage === "new" ? "original" : "new") === digest) {
        hint.textContent =
          "This is the same PDF. Select a different statement or enter the amounts manually.";
        return;
      }
      // Served from node_modules by the local server, so it has no local types.
      // @ts-ignore
      const pdf = await import("/pdf.min.mjs");
      pdf.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      task = pdf.getDocument({
        data: new Uint8Array(bytes),
        isEvalSupported: false,
        useWasm: false,
        disableFontFace: true,
        verbosity: 0,
      });
      const doc = await task.promise;
      if (doc.numPages > 60) throw Error();
      const found = { Paid: [], Share: [] };
      const rows = [];
      for (let page = 1; page <= doc.numPages; page++) {
        if (token !== reading) return;
        const sheet = await doc.getPage(page);
        const content = await sheet.getTextContent();
        const text = content.items.map((x) => x.str || "").join(" ");
        rows.push(...tableClaims(text, page));
        for (const [k, re] of Object.entries(labelsForAmount)) {
          for (const match of text.matchAll(re))
            found[k].push({ page, amount: match[1].replaceAll(",", "") });
        }
      }
      if (token !== reading) return;
      fingerprints.set(stage, digest);
      if (rows.length) {
        setClaims(stage, rows);
        hint.textContent =
          rows.length +
          " recognized claim rows. Select one and verify the service, provider and amounts. Matching dates alone cannot identify a claim.";
        return;
      }
      const results = [];
      for (const [k, items] of Object.entries(found)) {
        const label = k === "Paid" ? "Plan paid" : "Your share";
        if (items.length === 1) {
          input(stage + k).value = items[0].amount;
          results.push(label + " suggested from page " + items[0].page);
        } else
          results.push(
            label +
              (items.length ? " has multiple matches" : " was not found") +
              ". Enter manually.",
          );
      }
      hint.textContent = results.join(" · ");
    } catch {
      if (token === reading)
        hint.textContent =
          "Unable to read this PDF. Use a text PDF up to 15 MB and 60 pages, or enter amounts manually.";
    } finally {
      task?.destroy().catch(() => {});
      picker.value = "";
      pickers.forEach((x) => (x.disabled = false));
      input("reviewed").checked = false;
      compare();
    }
  };
}

function today(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

let reviewing, replyTo;
function drawReplies(c) {
  const target = el("replies");
  target.replaceChildren();
  const calls = c.calls.filter((call) => call.followUp);
  el("replyPanel").hidden = !calls.length;
  for (const call of calls) {
    const f = call.followUp;
    const received = c.tracker?.entries.find(
      (entry) => entry.replyTo === call.id,
    );
    const closed = f.state === "Closed";
    const late = !closed && !received && f.due && f.due < today();
    const row = node("div", "", "turn");
    const label = call.mode === "simulation" ? "Simulation" : "Phone";
    row.append(
      node(
        "span",
        label +
          " · " +
          today(new Date(call.started)) +
          " · " +
          call.id.slice(0, 8) +
          (f.version ? " · Reviewed" : " · Draft"),
      ),
    );
    const status = closed
      ? "Closed"
      : received
        ? "Received " + received.date
        : f.state === "Check"
          ? "Needs clarification"
          : f.state;
    row.append(
      node(
        "strong",
        [
          status,
          f.channel !== "Unknown" ? f.channel : "",
          f.reference ? "Ref " + f.reference : "",
          !closed && !received && f.due
            ? (late ? "Overdue " : "Expected by ") + f.due
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
        late ? "late" : "",
      ),
    );
    const task = closed
      ? ""
      : received
        ? "Review the written response in the timeline before deciding."
        : f.state === "Unavailable"
          ? "Check how to obtain a copy through another channel."
          : f.state === "Reported sent"
            ? "Check the delivery channel and record the reply when it arrives."
            : f.state !== "Promised"
              ? "Confirm whether the representative will send a written response."
              : late
                ? "Check for the missing reply and decide whether to follow up."
                : !f.due
                  ? "Verify the expected delivery date."
                  : "Check for a reply by the expected date.";
    if (f.reason) row.append(node("div", f.reason, "muted"));
    if (task) row.append(node("div", task));
    const review = node("button", "Review details", "light reviewReply");
    review.onclick = () => {
      reviewing = { id: c.id, call: call.id, version: f.version };
      el("replySource").textContent = f.evidence
        ? "Representative excerpt · " + f.evidence
        : "Check the call history for the original wording.";
      input("replyReason").value = f.reason ?? "";
      select("replyState").value = f.state;
      select("replyChannel").value = f.channel;
      input("replyReference").value = f.reference;
      input("replyDue").value = f.due;
      el("replyError").textContent = "";
      dialog("replyDialog").showModal();
    };
    row.append(review);
    if (!closed && !received) {
      const receive = node("button", "Record reply", "light receiveReply");
      receive.onclick = () => openCase(call.id);
      row.append(receive);
    }
    target.append(row);
  }
}
button("cancelReply").onclick = () => dialog("replyDialog").close();
form("replyForm").onsubmit = async (event) => {
  event.preventDefault();
  button("saveReply").disabled = true;
  try {
    const data = {
      ...reviewing,
      reason: input("replyReason").value,
      state: select("replyState").value,
      channel: select("replyChannel").value,
      reference: input("replyReference").value,
      due: input("replyDue").value,
    };
    await api("/review-reply", data);
    await refresh(data.id);
    dialog("replyDialog").close();
  } catch (error) {
    el("replyError").textContent = error.message;
  } finally {
    button("saveReply").disabled = false;
  }
};
function drawCase() {
  const c = current(),
    t = c.tracker,
    box = el("overview"),
    timeline = el("timeline");
  const money = (cents) => "$" + (cents / 100).toFixed(2);
  drawReplies(c);
  box.replaceChildren(node("strong", t?.status ?? "Open"));
  if (t?.due && t.status !== "Resolved") {
    const late = t.due < today();
    box.append(
      node(
        "span",
        " · " +
          (late ? "Overdue" : t.due === today() ? "Due today" : "Follow up") +
          " · " +
          t.due,
        late ? "late" : "",
      ),
    );
  }
  if (t?.disputed) {
    const bar = node("progress", "");
    bar.max = t.disputed;
    bar.value = t.recovered;
    bar.setAttribute("aria-label", "Recovery progress");
    box.append(
      bar,
      node(
        "div",
        money(t.recovered) +
          " recovered of " +
          money(t.disputed) +
          " · " +
          money(t.disputed - t.recovered) +
          " remaining",
      ),
    );
  }
  box.append(node("div", t?.next || "No next action recorded", "muted"));
  timeline.replaceChildren();
  const events = (t?.entries ?? []).map((e) => ({
    date: e.date,
    entry: e,
  }));
  for (const call of c.calls)
    events.push({ date: today(new Date(call.started)), call });
  events.sort((a, b) => b.date.localeCompare(a.date));
  if (!events.length)
    timeline.append(
      node("p", "Add a message, claim or document with Update case.", "muted"),
    );
  for (const { date, entry: e, call } of events) {
    const row = node("div", "", "turn");
    timeline.append(row);
    if (call) {
      row.append(node("span", date + " · " + call.mode + " · " + call.status));
      continue;
    }
    row.append(
      node(
        "span",
        date +
          " · " +
          e.kind +
          (e.replyTo ? " · Reply to " + e.replyTo.slice(0, 8) : "") +
          (e.share ? " · Selected for phone memory" : " · Private"),
      ),
      node("div", e.text),
    );
    if (e.extension) {
      const download = node(
        "button",
        "Download " + e.extension.toUpperCase(),
        "light download",
      );
      download.onclick = action(async () => {
        const { file } = await api("/attachment", { id: c.id, item: e.id });
        const bytes = Uint8Array.from(atob(file), (ch) => ch.charCodeAt(0));
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob([bytes], { type: "application/octet-stream" }),
        );
        link.download = e.kind + "." + e.extension;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      });
      row.append(download);
    }
    const toggle = node(
      "button",
      e.share ? "Exclude from memory" : "Include in memory",
      "light toggle",
    );
    toggle.disabled = active;
    toggle.onclick = action(async () => {
      await api("/track", {
        id: c.id,
        version: t.version,
        item: e.id,
        share: !e.share,
      });
      await refresh(c.id);
    });
    if (
      e.replyTo &&
      c.calls.some((x) => x.id === e.replyTo && x.mode === "simulation")
    )
      row.append(node("span", "Simulation only"));
    else row.append(toggle);
    const remove = node("button", "Remove", "light");
    remove.disabled = active;
    remove.onclick = action(async () => {
      if (
        !confirm(
          "Remove this entry and any attached file? Previous calls remain in history.",
        )
      )
        return;
      await api("/track", { id: c.id, version: t.version, remove: e.id });
      await refresh(c.id);
    });
    row.append(remove);
  }
}
button("editCase").onclick = () => openCase();
function openCase(link) {
  replyTo = link;
  const t = current().tracker;
  form("caseForm").reset();
  el("caseTitle").textContent = link
    ? "Record reply · " + link.slice(0, 8)
    : "Update " + current().name;
  select("kind").disabled = !!link;
  const simulation = current().calls.some(
    (x) => x.id === link && x.mode === "simulation",
  );
  input("useSummary").disabled = simulation;
  input("useSummary").closest("label").hidden = simulation;
  area("entryText").required = !!link;
  area("entryText").placeholder = link
    ? "Paste or summarize the written reply. Use synthetic details only."
    : "Record the source, key facts and unresolved questions";
  el("trackError").textContent = "";
  select("phase").value = link ? "Review" : (t?.status ?? "Open");
  input("due").value = t?.due ?? "";
  input("nextAction").value = t?.next ?? "";
  for (const field of ["disputed", "recovered"])
    input(field).value = ((t?.[field] ?? 0) / 100).toFixed(2);
  input("eventDate").value = today();
  dialog("caseDialog").showModal();
}
dialog("caseDialog").onclose = () => form("caseForm").reset();
button("cancelCase").onclick = () => dialog("caseDialog").close();
form("caseForm").onsubmit = async (event) => {
  event.preventDefault();
  const c = current();
  const file = input("evidence").files[0],
    text = area("entryText").value.trim(),
    share = input("useSummary").checked;
  const data = {
    id: c.id,
    version: c.tracker?.version ?? 0,
    status: select("phase").value,
    due: input("due").value,
    next: input("nextAction").value,
    disputed: input("disputed").value,
    recovered: input("recovered").value,
  };
  button("saveCase").disabled = true;
  try {
    if (+data.recovered > +data.disputed)
      throw Error("Recovered amount exceeds the disputed amount.");
    if ((replyTo || file || share) && !text)
      throw Error("Add a summary for this entry.");
    if (text)
      data.entry = {
        replyTo,
        kind: select("kind").value,
        date: input("eventDate").value,
        text,
        share,
      };
    if (file) {
      if (file.size > 15 * 1024 * 1024)
        throw Error("Choose a file up to 15 MB.");
      data.entry.file = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(Error("Could not read this file."));
        reader.readAsDataURL(file);
      });
    }
    await api("/track", data);
    await refresh(c.id);
    dialog("caseDialog").close();
  } catch (error) {
    el("trackError").textContent = error.message;
  } finally {
    button("saveCase").disabled = false;
  }
};
function memoryControls() {
  const c = current();
  button("dial").disabled = active || !ownerPhone || !!c.memory.issues.length;
  button("checkpoint").disabled = active || !c.memory.through;
}
button("cancelMemory").onclick = () => dialog("memoryDialog").close();
button("checkpoint").onclick = () => {
  const c = current(),
    call = c.calls.find((x) => x.id === c.memory.through);
  if (active || !call) return;
  const written = area("checkpointText"),
    check = input("checkedMemory"),
    save = button("saveMemory");
  el("memoryError").textContent = "";
  written.value = call.audit?.reviews.at(-1)?.text ?? c.draft;
  check.checked = false;
  const sources = el("sources");
  sources.replaceChildren();
  for (const x of c.calls.filter(
    (x) =>
      x.ended &&
      x.mode === "phone" &&
      !x.navigationModel &&
      x.audit?.scope !== "navigation" &&
      !x.status.endsWith("· Imported"),
  )) {
    const d = node("details", "");
    d.append(
      node(
        "summary",
        new Date(x.started).toLocaleString() + " · " + x.id.slice(0, 8),
      ),
    );
    for (const g of x.gaps) d.append(node("p", "Gap · " + g));
    x.turns.forEach((t, i) =>
      d.append(node("p", "#" + (i + 1) + " " + t.speaker + " — " + t.text)),
    );
    for (const r of x.audit?.reviews ?? [])
      d.append(node("p", "Checkpoint · " + r.text));
    sources.append(d);
  }
  function validate() {
    el("countMemory").textContent = written.value.length + " / 5000 characters";
    save.disabled =
      !check.checked || !written.value.trim() || written.value.length > 5000;
  }
  written.oninput = () => {
    check.checked = false;
    validate();
  };
  check.onchange = validate;
  validate();
  save.onclick = async () => {
    save.disabled = true;
    try {
      await api("/review-memory", {
        id: c.id,
        call: call.id,
        revision: call.audit?.reviews.length ?? 0,
        text: written.value,
      });
      dialog("memoryDialog").close();
      await refresh(c.id);
    } catch (e) {
      el("memoryError").textContent = e.message;
      validate();
    }
  };
  dialog("memoryDialog").showModal();
};
function choose(id) {
  if (id !== selected) {
    input("all").checked = false;
    input("search").value = "";
  }
  const draft =
    selected === id && area("note").dataset.saved !== area("note").value
      ? area("note").value
      : undefined;
  selected = id;
  drawCase();
  eobStatus();
  resetSharing();
  select("cases").value = id;
  el("brief").textContent = current().context || "No phone history yet.";
  const { memory: m, navigationMemory: n } = current();
  el("memoryState").textContent =
    m.status + " · " + m.next + " · " + m.text.length + " / 8000 characters";
  el("memoryIssues").textContent = m.issues.length
    ? "Calling paused. " + m.issues.join(" · ")
    : "";
  el("navMemory").textContent = n.text
    ? "Separate navigation memory · " + n.text
    : "";
  memoryControls();
  area("note").value = draft ?? current().note;
  area("note").dataset.saved = current().note;
  button("delete").disabled = active;
  input("consent").checked = false;
  input("menuMode").checked = false;
  render();
}
async function refresh(id = selected) {
  list = (await api("/history")).cases;
  if (!list.length) {
    await api("/create", { name: "Hospital rehearsal" });
    list = (await api("/history")).cases;
  }
  select("cases").replaceChildren(...list.map((c) => new Option(c.name, c.id)));
  choose(list.some((c) => c.id === id) ? id : list[0].id);
  loaded = true;
}
function action(fn) {
  return async () => {
    try {
      await fn();
    } catch (e) {
      el("error").textContent = e.message;
    }
  };
}
select("cases").onchange = () => choose(select("cases").value);
button("new").onclick = () => {
  el("newPanel").hidden = !el("newPanel").hidden;
};
button("create").onclick = action(async () => {
  const r = await api("/create", { name: input("newName").value });
  el("newPanel").hidden = true;
  input("newName").value = "";
  await refresh(r.id);
});
button("save").onclick = action(async () => {
  const note = area("note").value;
  const id = selected;
  await api("/note", { id, note });
  if (id === selected) area("note").dataset.saved = note;
  await refresh();
});
button("delete").onclick = action(async () => {
  if (
    confirm("Delete " + current().name + " and its entire encrypted history?")
  ) {
    await api("/delete", { id: selected });
    await refresh();
  }
});
input("search").oninput = render;
input("all").onchange = render;
button("withdraw").onclick = action(async () => {
  await api("/withdraw");
  await update("/status");
});
// Merge the live attempt from /status into the loaded archive. The full
// history is reloaded only when a call starts or ends, or after an edit.
function patch(attempt, caseId) {
  const c = list.find((x) => x.id === caseId);
  if (!attempt || !c) return false;
  const i = c.calls.findIndex((x) => x.id === attempt.id);
  if (i < 0) c.calls.unshift(attempt);
  else c.calls[i] = { ...c.calls[i], ...attempt };
  return true;
}
async function update(path, ticket, quote) {
  if (busy && path === "/status") return;
  busy = true;
  try {
    const s = await api(path, {
      id: selected,
      ticket,
      menu: input("menuMode").checked,
      consent: input("consent").checked,
      confirm: path === "/confirm-test",
      context: path === "/confirm-test" ? current()?.context : undefined,
      // The quote the owner reviewed, even if polling has since changed it.
      quote,
    });
    if (!loaded) el("error").textContent = "";
    form("login").hidden = true;
    el("desk").hidden = false;
    el("status").textContent = s.status;
    const changed = active !== s.active;
    active = s.active;
    const elapsed = Math.floor((Date.now() - s.started) / 1000);
    el("timer").textContent = active ? elapsed + "s" : "";
    const left = s.seconds - elapsed;
    el("cutoff").textContent =
      active && s.status !== "Simulating" && left <= 60
        ? "Hard stop in " +
          Math.max(0, left) +
          "s at the " +
          s.seconds / 60 +
          "-minute limit. Ask for a reference now; the partial history is kept."
        : "";
    if (!loaded || changed || path !== "/status") {
      await refresh();
      if (!active) await loadProfile();
    } else if (active && patch(s.attempt, s.case)) render();
    const last = current()?.calls[0];
    el("menuStatus").textContent = active
      ? last?.answerDetection && last.connected && !last.answer
        ? "Waiting to confirm that a person answered. Say hello."
        : (last?.navigation?.join(" → ") ?? "")
      : "";
    el("script").textContent =
      s.status === "Simulating"
        ? last?.turns.at(-1)?.text || "Dialing the test line…"
        : "";
    availableQuotes = s.quotes ?? { "gpt-realtime-2.1-mini": s.quote };
    showQuote();
    select("voiceModel").disabled = active;
    for (const id of [
      "menuMode",
      "simulate",
      "new",
      "manageProfile",
      "editCase",
      "aetnaOpen",
      "recipient",
      "create",
      "cases",
      "save",
      "consent",
      "note",
      "delete",
    ])
      control(id).disabled = active;
    for (const control of el("replies").querySelectorAll("button"))
      control.disabled = active;
    ownerPhone = s.to;

    el("sharing").hidden = active || !profile.version;
    memoryControls();
    button("stop").disabled = !active;
    button("withdraw").hidden = !active || s.status === "Simulating";
  } catch (e) {
    el("error").textContent = e.message;
  } finally {
    busy = false;
  }
}
form("login").onsubmit = async (e) => {
  e.preventDefault();
  key = input("key").value.trim();
  input("key").value = "";
  await update("/status");
  if (form("login").hidden) setInterval(() => update("/status"), 1000);
};
button("simulate").onclick = () => update("/simulate");
button("stop").onclick = () => update("/stop");
/** @type {Record<string,{id:string,text:string}|undefined>} */
let availableQuotes = {};
function showQuote() {
  const name = select("voiceModel").value,
    q = availableQuotes[name];
  quoted = q?.id ?? "";
  el("quote").textContent =
    q?.text ?? "Paid calls disabled. See setup in README.md.";
  el("liveHint").hidden = name !== "gpt-live-1.2";
}
select("voiceModel").onchange = showQuote;
let profile = { version: "", fields: [], organizations: [] },
  ownerPhone = "",
  quoted = "",
  reviewedQuote = "",
  review;
const labels = {
  name: "Legal name",
  dob: "Date of birth",
  phone: "Phone",
  address: "Address",
  email: "Email",
  last4: "SSN last four",
  ssn: "Full test SSN (optional)",
  organization: "Organization name",
  member: "Member ID",
  group: "Group number",
  account: "Hospital account",
};
function shareOptions() {
  input("introduce").checked = false;
  input("introduce").disabled = true;
  const org = profile.organizations[Number(select("recipient").value)];
  const options = [...profile.fields, ...(org?.fields || [])];
  el("shareFields").replaceChildren(
    ...options.map((f) => {
      const label = node("label", ""),
        box = node("input", "");
      box.type = "checkbox";
      box.id = "share-" + f;
      if (f === "name")
        box.onchange = () => {
          input("introduce").disabled = !box.checked;
          if (!box.checked) input("introduce").checked = false;
        };
      box.value = f;
      label.append(box, " " + labels[f]);
      return label;
    }),
  );
}
function resetSharing() {
  select("recipient").replaceChildren(
    new Option("Personal fields only", "-1"),
    ...profile.organizations.map((org, i) => new Option(org.label, String(i))),
  );
  shareOptions();
}
select("recipient").onchange = shareOptions;
async function loadProfile() {
  profile = (await api("/profile/status")).profile;
  button("manageProfile").textContent = profile.version
    ? "Manage profile"
    : "Create profile";
  el("profileInfo").textContent = profile.version
    ? "Encrypted on this Mac · " +
      profile.fields.length +
      " personal fields · " +
      profile.organizations.length +
      " organizations"
    : "No rehearsal profile saved";
  el("sharing").hidden = active || !profile.version;
  resetSharing();
}
function inputField(k, v) {
  const label = node("label", labels[k]),
    box = node("input", "");
  box.name = k;
  box.autocomplete = "off";
  box.maxLength = 150;
  box.value = v || "";
  if (k === "dob") box.type = "date";
  if (k === "ssn" || k === "last4") {
    box.type = "password";
    box.maxLength = k === "ssn" ? 9 : 4;
    box.inputMode = "numeric";
  }
  if (!["organization", "member", "account", "group"].includes(k))
    box.id = "pf-" + k;
  label.append(box);
  return label;
}
function addOrg(values = {}) {
  const group = node("fieldset", "", "profileGrid");
  for (const f of ["organization", "account", "member", "group"])
    group.append(inputField(f, values[f]));
  const remove = node("button", "Remove organization", "light");
  remove.onclick = () => group.remove();
  group.append(remove);
  el("orgs").append(group);
}
button("addOrg").onclick = () => addOrg();
function editProfile(values) {
  el("personalFields").replaceChildren(
    ...["name", "dob", "email", "phone", "address", "last4", "ssn"].map((f) =>
      inputField(f, values[f]),
    ),
  );
  el("orgs").replaceChildren();
  for (const row of values.organizations || []) addOrg(row);
  el("profileFields").hidden = false;
  button("revealProfile").hidden = true;
  input("profilePass").readOnly = !!profile.version;
  refreshLock();
}
let lockTimer;
function refreshLock() {
  clearTimeout(lockTimer);
  lockTimer = setTimeout(() => dialog("profileDialog").close(), 120000);
}
dialog("profileDialog").oninput = refreshLock;
function lockProfile() {
  clearTimeout(lockTimer);
  el("profileFields").hidden = true;
  el("personalFields").replaceChildren();
  el("orgs").replaceChildren();
  input("profilePass").value = "";
  input("profilePass").readOnly = false;
  el("profileError").textContent = "";
}
button("manageProfile").onclick = () => {
  lockProfile();
  el("passLabel").textContent = profile.version
    ? "Enter your profile passphrase"
    : "Create a passphrase (12+ characters). Keep it safe. It cannot be reset.";
  button("deleteProfile").hidden = !profile.version;
  button("revealProfile").hidden = !profile.version;
  if (!profile.version) editProfile({});
  dialog("profileDialog").showModal();
  refreshLock();
};
dialog("profileDialog").onclose = lockProfile;
button("closeProfile").onclick = () => dialog("profileDialog").close();
function readFields(container) {
  return Object.fromEntries(
    [...container.querySelectorAll("input")].map((n) => [n.name, n.value]),
  );
}
async function manage(op) {
  const pass = input("profilePass").value;
  if (pass.length < 12) {
    el("profileError").textContent = "Use at least 12 characters.";
    return;
  }
  const data = { pass, version: profile.version };
  if (op === "save") {
    data.values = {
      ...readFields(el("personalFields")),
      organizations: [...el("orgs").children].map(readFields),
    };
    if (data.values.ssn && !/^000\d{6}$/.test(data.values.ssn)) {
      el("profileError").textContent =
        "Test SSNs must be nine digits beginning with 000.";
      return;
    }
    if (data.values.last4 && !/^\d{4}$/.test(data.values.last4)) {
      el("profileError").textContent = "Enter exactly four digits.";
      return;
    }
  }
  if (
    op === "delete" &&
    !confirm("Delete the encrypted profile? Your cases will remain.")
  )
    return;
  try {
    const result = await api("/profile/" + op, data);
    if (op === "reveal") {
      if (dialog("profileDialog").open) editProfile(result.values);
      return;
    }
    await loadProfile();
    dialog("profileDialog").close();
  } catch {
    el("profileError").textContent =
      "Check your passphrase and unique organization names. Refresh if the profile changed.";
  }
}
for (const op of ["save", "reveal", "delete"])
  button(op + "Profile").onclick = () => manage(op);
dialog("approval").onclose = () => {
  input("approvePass").value = "";
  review = undefined;
};
button("cancelReview").onclick = () => dialog("approval").close();
button("approveCall").onclick = async () => {
  const requested = review,
    agreed = reviewedQuote;
  button("approveCall").disabled = true;
  try {
    const r = await api("/profile/review", {
      ...requested,
      pass: input("approvePass").value,
    });
    if (!dialog("approval").open || requested !== review) return;
    dialog("approval").close();
    resetSharing();
    await update("/confirm-test", r.ticket, agreed);
  } catch {
    el("approvalError").textContent =
      "Approval failed. Check your passphrase or refresh the case.";
  } finally {
    button("approveCall").disabled = false;
  }
};

button("dial").onclick = () => {
  if (area("note").value !== current().note) {
    alert("Save your notes before calling.");
    return;
  }
  const fields = [...el("shareFields").querySelectorAll("input:checked")].map(
    (x) => /** @type {HTMLInputElement} */ (x).value,
  );
  if (
    input("menuMode").checked &&
    (!input("consent").checked || fields.length)
  ) {
    alert(
      "For keypad navigation, enable transcription and uncheck all profile fields.",
    );
    return;
  }
  if (
    select("voiceModel").value === "gpt-live-1.2" &&
    (fields.length || input("menuMode").checked)
  ) {
    alert(
      "GPT-Live rehearsals require profile fields and keypad navigation to be off.",
    );
    return;
  }
  if (fields.length) {
    reviewedQuote = quoted;
    review = {
      id: selected,
      version: profile.version,
      to: ownerPhone,
      introduce: input("introduce").checked,
      org: Number(select("recipient").value),
      fields,
    };
    el("reviewText").textContent =
      current().name +
      " · " +
      select("recipient").selectedOptions[0].textContent +
      "\n" +
      el("quote").textContent +
      "\n\nSend to OpenAI for this call only: " +
      fields.map((f) => labels[f]).join(", ") +
      (review.introduce
        ? ". The greeting will say “I’m calling on behalf of” followed by the approved name."
        : ".") +
      " The assistant can speak these details. Transcript " +
      (input("consent").checked ? "on" : "off") +
      ".\n\nPhone memory\n" +
      el("brief").textContent;
    el("approvalError").textContent = "";
    dialog("approval").showModal();
    return;
  }
  const agreed = quoted;
  if (
    confirm(
      "Start a paid test using the displayed memory for " +
        current().name +
        "? " +
        el("quote").textContent +
        (input("menuMode").checked
          ? " · Automatic billing keypad enabled · Up to five single digits"
          : "") +
        " · Transcript " +
        (input("consent").checked ? "on" : "off") +
        "\n\nPhone memory\n" +
        el("brief").textContent,
    )
  ) {
    button("dial").disabled = true;
    button("stop").disabled = false;
    update("/confirm-test", undefined, agreed);
  }
};
