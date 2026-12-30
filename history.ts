import {
  delivery,
  reviewReply,
  summarizeReply,
  type FollowUp,
} from "./followup.ts";
import {
  compose,
  scopeOf,
  suggest,
  type Memory,
  type Audit,
} from "./memory.ts";
import { revision, type Tracker } from "./tracker.ts";
import {
  model as voice,
  ratesFor,
  historicalRates,
  type Rates,
} from "./pricing.ts";
import type { Figures } from "./aetna.ts";
import type { Snapshot } from "./profile.ts";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  rmSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";

// Transcription can insert sentence breaks inside an identifier.
// After punctuation consume only the resumed value. "One moment" and
// "In 30 days" introduce ordinary sentences, while "H 12345" is an ID.
const spokenDigit = String.raw`\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b`;
const digitGroup = String.raw`(?:\d+|${spokenDigit})`;
const prefix = String.raw`(?:um+|uh+|erm+|it[’\x27]s|it\s+is)`;
// Keep explicit counts, but do not exempt short private fragments just
// because an unrelated word follows them.
const count = String.raw`\d{1,2}\s+(?:claims?|bills?|visits?|payments?|days?|weeks?|months?|years?|hours?|minutes?)\b`;
const code = String.raw`(?:[a-z]{1,3}-?|[a-z]\s+)?\d[a-z0-9]*(?:[/-][a-z0-9]+)*`;
const identifier = String.raw`(?!${count})(?:${code}|${spokenDigit}[,\s-]+${digitGroup})(?:[,\s-]+${digitGroup})*`;
const privateField = new RegExp(
  String.raw`\b(?:dob|date of birth|social security|ssn|member id|password|passcode|verification code|account number)\b[^.!?]*(?:[.!?]+\s*(?:${prefix}[,\s]+)?${identifier})*`,
  "gi",
);
const isolatedPrefix = new RegExp(String.raw`^\s*${prefix}[,\s]*$`, "i");

export function continuesPrivateField(before: string, after: string) {
  // Probe only the boundary while an isolated prefix awaits its value.
  const filler = isolatedPrefix.test(after);
  const joined = before + " " + after + (filler ? " 0" : "");
  for (const m of joined.matchAll(privateField)) {
    if (m.index < before.length && m.index + m[0].length > before.length)
      return true;
  }
  return false;
}

export function redact(text: string) {
  return text
    .replace(/\S+@\S+/g, "[email]")
    .replace(privateField, "[private]")
    .replace(
      /(?:(?:\d|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)[ ,.()\/-]*){7,}/gi,
      "[digits] ",
    )
    .replace(
      /(?:\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b[ ,.-]*){4,}/gi,
      "[digits] ",
    );
}
type Turn = {
  delivery?: string;
  id: string;
  speaker: "Assistant" | "Billing";
  text: string;
  at: number;
};
type Mode = "phone" | "simulation";
// A conflict is a machine reported after a person.
export type Verdict = "human" | "machine" | "unknown" | "conflict";
export type Attempt = {
  audit?: Audit;
  navigationModel?: string;
  // Null for an offline simulation, which uses no provider. Absent only on
  // attempts saved before models were recorded.
  model: string | null;
  rates: Rates | null;
  answerDetection?: boolean;
  answer?: Verdict;
  // Set only on screened calls: whether the assistant was allowed to speak.
  released?: boolean;
  liveStarted?: number;
  liveEnded?: number;
  followUp?: FollowUp;
  id: string;
  mode: Mode;
  navigation?: string[];
  introduce?: boolean;
  approvedFields: string[];
  started: number;
  updated: number;
  // Null means unknown. Detection is billed per call, not by stream time.
  estimate: {
    twilio: number | null;
    detection?: number | null;
    openai: number | null;
  };
  latency?: { count: number; total: number; max: number };
  connected?: number;
  ended?: number;
  status: string;
  summary: string;
  turns: Turn[];
  gaps: string[];
  usage: {
    input: number;
    output: number;
    audioIn: number;
    audioOut: number;
    cached: number;
    responses: number;
  };
};
export type Case = {
  memory?: Memory;
  tracker?: Tracker;
  aetna?: Figures;
  id: string;
  name: string;
  context: string;
  note: string;
  calls: Attempt[];
};
// A refusal the owner can act on. Everything else stays a generic failure.
export class Refused extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
export function refusal(e: unknown, fallback: number) {
  return e instanceof Refused
    ? { code: e.code, error: e.message }
    : { code: fallback };
}
const valid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function directory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw Error("Invalid directory");
}
function summarize(call: Attempt) {
  const quotes = call.turns.filter((t) => t.speaker === "Billing");
  const important = quotes.filter((t) =>
    /ref|credit|claim|balance|refund|follow|days?|week|email|\$/i.test(t.text),
  );
  const selected = [...new Set([...important.slice(-4), ...quotes.slice(-2)])];
  return selected
    .map((t) => "#" + (call.turns.indexOf(t) + 1) + " " + t.text.slice(0, 300))
    .join("\n");
}
export class History {
  root: string;
  key: Buffer;
  constructor(root: string, key: Buffer) {
    this.root = root;
    this.key = key;
    directory(root);
    for (const c of this.list()) {
      for (const call of c.calls)
        if (!call.ended) {
          this.recover(c, call);
          call.gaps.push("Session interrupted. Last turn may be incomplete.");
          this.save(c, call, "Interrupted");
        }
    }
  }
  // A live call writes only its own files, so an attempt left in progress is
  // rebuilt from those committed files before it is marked interrupted. A file
  // that exists but cannot be read is set aside untouched, because the save
  // that follows would replace it, and its gap pauses dialing until reviewed.
  private recover(c: Case, call: Attempt) {
    const prefix = "calls/" + call.id + "/";
    const folder = join(this.file(c.id), prefix);
    const present = existsSync(folder) ? readdirSync(folder) : [];
    const gaps: string[] = [];
    const load = (file: string, label: string, ok: (x: any) => boolean) => {
      const aside = file + ".unreadable-";
      // An earlier recovery may have stopped after setting the file aside.
      let damaged = present.some((x) => x.startsWith(aside));
      let value;
      if (present.includes(file))
        try {
          value = JSON.parse(this.read(c.id, prefix + file));
          if (!ok(value)) throw Error("Unexpected content");
        } catch {
          value = undefined;
          damaged = true;
          renameSync(join(folder, file), join(folder, aside + randomUUID()));
        }
      if (damaged)
        gaps.push(label + " unreadable at recovery. Original file preserved.");
      return value;
    };
    const state = load(
      "status.json.enc",
      "Status",
      (x) => Array.isArray(x?.gaps) && !!x.usage,
    );
    if (state) Object.assign(call, state);
    const audit = load("context.json.enc", "Context audit", (x) =>
      Array.isArray(x?.reviews),
    );
    if (audit) call.audit = audit;
    const turns = load(
      "transcript.json.enc",
      "Transcript",
      (x) =>
        Array.isArray(x) && x.every((turn) => typeof turn?.text === "string"),
    );
    if (turns?.length > call.turns.length) call.turns = turns;
    call.gaps.push(...gaps);
  }
  private file(id: string) {
    if (!valid.test(id)) throw Error("Invalid case");
    return join(this.root, id);
  }
  private write(id: string, name: string, content: string) {
    const dest = join(this.file(id), name);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(id + "/" + name));
    const encrypted = Buffer.concat([
      iv,
      cipher.update(content, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const tmp = dest + "." + randomUUID();
    writeFileSync(tmp, encrypted, { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, dest);
  }
  private read(id: string, name: string) {
    const folder = this.file(id);
    if (!lstatSync(folder).isDirectory()) throw Error("Invalid case");
    const data = readFileSync(join(folder, name));
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      data.subarray(0, 12),
    );
    decipher.setAAD(Buffer.from(id + "/" + name));
    decipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([
      decipher.update(data.subarray(12, -16)),
      decipher.final(),
    ]).toString();
  }
  get(id: string): Case {
    const c: Case = JSON.parse(this.read(id, "case.json.enc"));
    this.prepare(c);
    return c;
  }
  private prepare(c: Case) {
    c.memory = compose(c, "phone");
    c.context = c.memory.text;
  }
  preview(c: Case, filter: (s: string) => string) {
    const memory = compose(c, "phone", filter);
    return {
      ...c,
      context: memory.text,
      memory,
      navigationMemory: compose(c, "navigation"),
      draft: filter(suggest(c)),
    };
  }
  checkpoint(
    id: string,
    data: Record<string, unknown>,
    filter: (s: string) => string,
  ) {
    let c: Case;
    try {
      c = this.get(id);
    } catch {
      throw new Refused(404, "That case is no longer available.");
    }
    const call = c.calls.find((x) => x.id === data.call);
    if (!call) throw new Refused(404, "That attempt is not in this case.");
    if (
      typeof data.text !== "string" ||
      !data.text.trim() ||
      data.text.length > 5000
    )
      throw new Refused(400, "A checkpoint needs 1 to 5,000 characters.");
    if (!call.ended || scopeOf(call) !== "phone")
      throw new Refused(409, "Only a completed phone attempt can be reviewed.");
    if (c.memory?.through !== call.id)
      throw new Refused(
        409,
        "A newer attempt exists. Review the latest one instead.",
      );
    const audit = (call.audit ??= { scope: "phone", reviews: [] });
    if (data.revision !== audit.reviews.length)
      throw new Refused(409, "This checkpoint changed elsewhere. Reopen it.");
    const previous = c.calls.find(
      (x) => x !== call && x.audit?.scope === "phone" && x.audit.reviews.length,
    );
    audit.reviews.push({
      at: Date.now(),
      text: redact(filter(data.text.trim())),
      previous: previous?.id,
    });
    this.save(c, call);
  }
  attachment(id: string, item: string) {
    const c = this.get(id);
    if (!c.tracker?.entries.some((e) => e.id === item && e.extension))
      throw Error("Unknown attachment");
    return this.read(id, "documents/" + item + ".enc");
  }
  review(
    id: string,
    data: Record<string, unknown>,
    filter: (s: string) => string = (s) => s,
  ) {
    const c = this.get(id);
    const call = c.calls.find((x) => x.id === data.call);
    if (!call?.ended) throw Error("Unknown call");
    call.followUp = reviewReply(call.followUp, data, (s) => redact(filter(s)));
    this.save(c, call);
  }
  track(
    id: string,
    data: Record<string, unknown>,
    filter: (s: string) => string = (s) => s,
  ) {
    const c = this.get(id);
    const { tracker, upload } = revision(c.tracker, data, (s) =>
      redact(filter(s)),
    );
    if (
      tracker.entries.some(
        (e) =>
          e.replyTo &&
          !c.calls.some(
            (x) =>
              x.id === e.replyTo &&
              x.followUp &&
              (!e.share || x.mode === "phone"),
          ),
      )
    )
      throw Error("Unknown reply");
    c.tracker = tracker;
    const folder = join(this.file(id), "documents");
    if (upload) {
      directory(folder);
      this.write(id, "documents/" + upload.id + ".enc", upload.file);
    }
    this.save(c);
    if (typeof data.remove === "string")
      rmSync(join(folder, data.remove + ".enc"), { force: true });
  }
  list() {
    return readdirSync(this.root)
      .filter((x) => valid.test(x))
      .map((x) => this.get(x));
  }
  create(name: string) {
    const id = randomUUID();
    const c: Case = {
      id,
      name: redact(name.trim()).slice(0, 80) || "Rehearsal",
      note: "",
      context: "",
      calls: [],
    };
    directory(this.file(id));
    this.save(c);
    return c;
  }
  remove(id: string) {
    this.get(id);
    rmSync(this.file(id), { recursive: true });
  }
  note(id: string, note: string) {
    const c = this.get(id);
    c.note = redact(note).slice(0, 1200);
    this.save(c);
  }
  begin(
    id: string,
    mode: Mode,
    consent: boolean,
    snapshot?: Snapshot,
    navigation = false,
    selected: string = voice,
  ) {
    const c = this.get(id);
    const scope = navigation ? "navigation" : mode;
    const before = compose(
      c,
      scope,
      scope === "phone" ? snapshot?.scrub : undefined,
    );
    const call: Attempt = {
      audit: { scope, before, reviews: [] },
      id: randomUUID(),
      mode,
      introduce:
        snapshot?.introduce === true &&
        mode === "phone" &&
        !!snapshot.fields.name,
      approvedFields: Object.keys(snapshot?.fields ?? {}),
      model: mode === "simulation" ? null : selected,
      rates: mode === "simulation" ? null : ratesFor(selected),
      // Navigation is meant to reach a machine, so only other calls screen.
      answerDetection: mode === "phone" && !navigation,
      released: mode === "phone" && !navigation ? false : undefined,
      started: Date.now(),
      updated: Date.now(),
      estimate: { twilio: null, detection: null, openai: null },
      latency: { count: 0, total: 0, max: 0 },
      status: "In progress",
      turns: [],
      gaps: consent ? [] : ["Transcription disabled"],
      summary: "",
      usage: {
        input: 0,
        output: 0,
        audioIn: 0,
        audioOut: 0,
        cached: 0,
        responses: 0,
      },
    };
    c.calls.unshift(call);
    this.save(c, call);
    return new Journal(this, c, call, consent, snapshot);
  }
  // Hot path during a call: only this attempt's own files are rewritten, so
  // the case record is not re-encrypted for every turn, mark and usage event.
  live(c: Case, call: Attempt) {
    this.price(call);
    this.attemptFiles(c, call);
  }
  private price(call: Attempt) {
    call.updated = call.ended ?? Date.now();
    if (call.mode === "simulation") {
      call.estimate = { twilio: null, detection: 0, openai: null };
      return;
    }
    const u = call.usage;
    const elapsed = call.connected ? call.updated - call.connected : 0;
    // Attempts saved before rates were recorded ran on the pilot Mini card.
    call.model ??= "gpt-realtime-mini";
    const r = (call.rates ??= historicalRates(call.model));
    call.estimate = {
      twilio: call.connected
        ? Math.max(1, Math.ceil(elapsed / 60000)) * r.minute
        : null,
      // Detection runs once a call is answered, which a connected stream or a
      // verdict proves. Otherwise it is unknown whether the fee applies.
      detection: !call.answerDetection
        ? 0
        : call.connected || call.answer
          ? r.detection
          : null,
      openai: r.activeMinute
        ? call.liveStarted
          ? (Math.max(0, (call.liveEnded ?? call.updated) - call.liveStarted) *
              r.activeMinute) /
            60000
          : null
        : u.responses
          ? (r.audioIn * u.audioIn +
              r.audioOut * u.audioOut +
              r.textIn * (u.input - u.audioIn) +
              r.textOut * (u.output - u.audioOut)) /
            1e6
          : null,
    };
  }
  private attemptFiles(c: Case, call: Attempt, status?: string) {
    const prefix = "calls/" + call.id + "/";
    directory(join(this.file(c.id), "calls"));
    directory(join(this.file(c.id), prefix));
    const { turns, summary, audit, ...state } = call;
    if (audit)
      this.write(c.id, prefix + "context.json.enc", JSON.stringify(audit));
    this.write(c.id, prefix + "status.json.enc", JSON.stringify(state));
    this.write(c.id, prefix + "transcript.json.enc", JSON.stringify(turns));
    if (status) this.write(c.id, prefix + "summary.md.enc", summary);
  }
  // The authenticated case snapshot is authoritative. Written at each
  // milestone: creation, connection and exit, including failures.
  save(c: Case, call?: Attempt, status?: string) {
    if (call && status) {
      call.status = status;
      call.ended = status === "Interrupted" ? call.updated : Date.now();
      call.summary = summarize(call);
      if (!call.navigationModel) call.followUp = summarizeReply(call.turns);
    }
    if (call) this.price(call);
    this.prepare(c);
    if (call && status) {
      const audit = (call.audit ??= { scope: scopeOf(call), reviews: [] });
      audit.after = compose(c, audit.scope);
    }
    this.write(c.id, "case.json.enc", JSON.stringify(c));
    if (!call || status || call.ended)
      this.write(c.id, "context.md.enc", c.context);
    if (call) this.attemptFiles(c, call, status);
  }
}

export class Journal {
  db: History;
  c: Case;
  call: Attempt;
  allowed: boolean;
  seen = new Set<string>();
  times = new Map<string, number>();
  identity: Record<string, string>;
  filter: (s: string) => string;
  constructor(
    db: History,
    c: Case,
    call: Attempt,
    allowed: boolean,
    snapshot?: Snapshot,
  ) {
    this.identity = snapshot?.fields ?? {};
    this.filter = snapshot?.scrub ?? ((s) => s);
    this.db = db;
    this.c = c;
    this.call = call;
    this.allowed = allowed;
  }
  get memory() {
    return this.call.audit?.before?.text ?? "";
  }
  navigate(event: string) {
    if (this.call.ended || !this.allowed) return;
    const events = (this.call.navigation ??= []);
    if (events.at(-1) !== event) {
      events.push(event);
      this.checkpoint();
    }
  }
  // Operational outcome only, so it is recorded with or without consent.
  answered(verdict: Verdict) {
    if (this.call.ended || this.call.answer === verdict) return;
    this.call.answer = verdict;
    if (verdict === "conflict" && this.call.released)
      this.call.gaps.push(
        "Answer detection conflict. The call may have reached a recording.",
      );
    this.checkpoint();
  }
  checkpoint(milestone = false) {
    if (this.call.ended) return;
    if (milestone) this.db.save(this.c, this.call);
    else this.db.live(this.c, this.call);
  }
  gap(reason: string) {
    if (this.call.ended || this.call.gaps.includes(reason)) return;
    this.call.gaps.push(reason);
    this.checkpoint();
  }
  withdraw() {
    this.allowed = false;
    this.gap("Owner stopped transcription");
  }
  stamp(id: string, at = Date.now()) {
    if (id && this.allowed && !this.times.has(id)) this.times.set(id, at);
  }
  turn(id: string, speaker: Turn["speaker"], text: string) {
    if (
      !this.allowed ||
      this.call.ended ||
      !id ||
      !text ||
      this.call.turns.some((t) => t.id === id)
    )
      return;
    this.stamp(id);
    const filtered = this.filter(text);
    this.call.turns.push({
      id,
      speaker,
      text: redact(filtered),
      delivery: speaker === "Billing" ? delivery(filtered) : undefined,
      at: this.times.get(id)!,
    });
    this.call.turns.sort(
      (a, b) =>
        a.at - b.at ||
        [...this.times.keys()].indexOf(a.id) -
          [...this.times.keys()].indexOf(b.id),
    );
    this.checkpoint();
  }
  // Operational timing only, so it is recorded with or without consent. Kept in
  // memory until the next checkpoint: a write here would delay the reply audio.
  latency(ms: number) {
    if (this.call.ended || ms < 0) return;
    const l = (this.call.latency ??= { count: 0, total: 0, max: 0 });
    l.count++;
    l.total += ms;
    l.max = Math.max(l.max, ms);
  }
  usage(id: string, u: any) {
    if (!id || !u || this.seen.has(id) || this.call.ended) return;
    this.seen.add(id);
    const totals = this.call.usage;
    totals.input += u.input_tokens ?? 0;
    totals.output += u.output_tokens ?? 0;
    totals.audioIn += u.input_token_details?.audio_tokens ?? 0;
    totals.audioOut += u.output_token_details?.audio_tokens ?? 0;
    totals.cached += u.input_token_details?.cached_tokens ?? 0;
    totals.responses++;
    this.checkpoint();
  }
  finish(status: string) {
    if (this.call.ended) return;
    if (
      this.allowed &&
      [...this.times.keys()].some(
        (id) => !this.call.turns.some((t) => t.id === id),
      )
    )
      this.gap("Missing or interrupted speech");
    this.identity = {};
    this.filter = (s) => s;
    this.db.save(this.c, this.call, status);
  }
}
