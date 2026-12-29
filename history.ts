import {
  delivery,
  reviewReply,
  summarizeReply,
  type FollowUp,
} from "./followup.ts";
import { brief, revision, type Tracker } from "./tracker.ts";
import type { Figures } from "./aetna.ts";
import type { Snapshot } from "./profile.ts";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  rmSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";

export function redact(text: string) {
  return text
    .replace(/\S+@\S+/g, "[email]")
    .replace(
      /\b(?:dob|date of birth|social security|ssn|member id|password|passcode|verification code|account number)\b[^.!?]*/gi,
      "[private]",
    )
    .replace(/(?:\d[ .()\/-]*){7,}/g, "[digits] ")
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
type Attempt = {
  navigationModel?: string;
  followUp?: FollowUp;
  id: string;
  mode: Mode;
  navigation?: string[];
  introduce?: boolean;
  approvedFields: string[];
  started: number;
  updated: number;
  estimate: { twilio: number | null; openai: number | null };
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
type Case = {
  tracker?: Tracker;
  aetna?: Figures;
  id: string;
  name: string;
  context: string;
  note: string;
  calls: Attempt[];
};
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
          call.gaps.push("Session interrupted. Last turn may be incomplete.");
          this.save(c, call, "Interrupted");
        }
    }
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
    return JSON.parse(this.read(id, "case.json.enc"));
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
  begin(id: string, mode: Mode, consent: boolean, snapshot?: Snapshot) {
    const c = this.get(id);
    const call: Attempt = {
      id: randomUUID(),
      mode,
      introduce:
        snapshot?.introduce === true &&
        mode === "phone" &&
        !!snapshot.fields.name,
      approvedFields: Object.keys(snapshot?.fields ?? {}),
      started: Date.now(),
      updated: Date.now(),
      estimate: { twilio: null, openai: null },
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
  // The authenticated case snapshot is authoritative. Derived files are scoped to the attempt.
  save(c: Case, call?: Attempt, status?: string) {
    if (call && status) {
      call.status = status;
      call.ended = status === "Interrupted" ? call.updated : Date.now();
      call.summary = summarize(call);
      if (!call.navigationModel) call.followUp = summarizeReply(call.turns);
    }
    if (call) {
      call.updated = call.ended ?? Date.now();
      const u = call.usage;
      const elapsed = call.connected ? call.updated - call.connected : 0;
      call.estimate = {
        twilio: call.connected
          ? Math.max(1, Math.ceil(elapsed / 60000)) * 0.0184
          : null,
        openai: u.responses
          ? (10 * u.audioIn +
              20 * u.audioOut +
              0.6 * (u.input - u.audioIn) +
              2.4 * (u.output - u.audioOut)) /
            1e6
          : null,
      };
    }
    const past = c.calls.filter(
      (x) => x.mode === "phone" && x.ended && !x.navigationModel,
    );
    const references = past
      .filter((x, i) => i >= 2 || !x.summary)
      .flatMap((x) =>
        x.turns.flatMap((t, i) =>
          t.speaker === "Billing" &&
          /reference|case number|claim number|deadline|due date|follow up/i.test(
            t.text,
          )
            ? [x.id.slice(0, 8) + " #" + (i + 1) + " " + t.text.slice(0, 180)]
            : [],
        ),
      )
      .slice(0, 6);
    const recent = past
      .filter((x) => x.summary)
      .slice(0, 6)
      .map(
        (x) =>
          new Date(x.started).toISOString() +
          " " +
          x.id.slice(0, 8) +
          " " +
          x.status +
          (x.gaps.length ? " (partial)" : "") +
          "\n" +
          x.summary,
      );
    c.context = [
      c.note && "Owner notes (corrections take priority): " + c.note,
      brief(c.tracker),
      ...references,
      ...recent,
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000);
    this.write(c.id, "case.json.enc", JSON.stringify(c));
    if (!call || status) this.write(c.id, "context.md.enc", c.context);
    if (call) {
      const prefix = "calls/" + call.id + "/";
      directory(join(this.file(c.id), "calls"));
      directory(join(this.file(c.id), prefix));
      const { turns, summary, ...state } = call;
      this.write(c.id, prefix + "status.json.enc", JSON.stringify(state));
      this.write(c.id, prefix + "transcript.json.enc", JSON.stringify(turns));
      if (status) this.write(c.id, prefix + "summary.md.enc", summary);
    }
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
    return this.call.mode === "phone"
      ? this.filter(this.c.context)
      : (this.c.calls.find(
          (x) => x.mode === "simulation" && x.ended && x.summary,
        )?.summary ?? "");
  }
  navigate(event: string) {
    if (this.call.ended || !this.allowed) return;
    const events = (this.call.navigation ??= []);
    if (events.at(-1) !== event) {
      events.push(event);
      this.checkpoint();
    }
  }
  checkpoint() {
    if (!this.call.ended) this.db.save(this.c, this.call);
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
  stamp(id: string) {
    if (id && this.allowed && !this.times.has(id))
      this.times.set(id, Date.now());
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
