import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  hkdfSync,
  scryptSync,
} from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  existsSync,
} from "node:fs";

const personal = ["name", "dob", "address", "phone", "email", "last4"];
const orgKeys = ["organization", "account", "member", "group"];
type Fields = Record<string, string>;
type Details = { personal: Fields; organizations: Fields[] };
type Stored = {
  version: string;
  details: Details;
  secret: string;
  verifier: string;
};
export type Snapshot = {
  introduce?: boolean;
  fields: Fields;
  scrub: (text: string) => string;
};
type Grant = {
  ticket: string;
  to: string;
  id: string;
  version: string;
  until: number;
  snapshot: Snapshot;
};

function seal(key: Buffer, text: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([
    iv,
    cipher.update(text, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
function unseal(key: Buffer, bytes: Buffer) {
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([
    cipher.update(bytes.subarray(12, -16)),
    cipher.final(),
  ]).toString();
}
function pick(input: any, keys: string[]) {
  const result: Fields = {};
  for (const field of keys) {
    const v = input[field] ?? "";
    if (typeof v !== "string" || v.length > 150 || /[\x00-\x1f]/.test(v))
      throw Error();
    if (v.trim()) result[field] = v.trim();
  }
  return result;
}

function scrubber(details: Details) {
  const values = [
    ...Object.values(details.personal),
    ...details.organizations.flatMap((x) => Object.values(x)),
  ];
  const terms = [
    ...values,
    ...(details.personal.name?.split(/\s+/) ?? []).filter((s) => s.length >= 2),
  ];
  if (details.personal.dob) {
    const [year, month, day] = details.personal.dob.split("-");
    const date = new Date(details.personal.dob);
    const long = date.toLocaleString("en-US", {
      month: "long",
      timeZone: "UTC",
    });
    const short = date.toLocaleString("en-US", {
      month: "short",
      timeZone: "UTC",
    });
    for (const m of [month, String(Number(month)), long, short]) {
      for (const d of [day, String(Number(day))]) {
        for (const suffix of ["", "th", "st", "nd", "rd"])
          terms.push(m + d + suffix + year);
      }
    }
  }
  const patterns = [...new Set(terms)]
    .sort((a, b) => b.length - a.length)
    .map((value) => {
      const chars = Array.from(value).filter((c) => /[\p{L}\p{N}]/u.test(c));
      return chars.length
        ? new RegExp(
            "(?<![\\p{L}\\p{N}])" +
              chars.join("[\\s.,@+()/_-]*") +
              "(?![\\p{L}\\p{N}])",
            "giu",
          )
        : null;
    });
  return (text: string) =>
    patterns.reduce((s, p) => (p ? s.replace(p, "[profile]") : s), text);
}

export class Profile {
  private file: string;
  private key: Buffer;
  private grant?: Grant;
  private timer?: NodeJS.Timeout;
  constructor(file: string, master: Buffer) {
    this.file = file;
    this.key = Buffer.from(
      hkdfSync("sha256", master, "", "rehearsal-profile-v1", 32),
    );
  }
  private load(): Stored {
    return JSON.parse(unseal(this.key, readFileSync(this.file)));
  }
  private passphraseKey(pass: string, version: string) {
    if (typeof pass !== "string" || pass.length < 12 || pass.length > 256)
      throw Error("Invalid passphrase");
    return scryptSync(pass, version, 32);
  }
  private unlock(pass: string) {
    const s = this.load();
    // Full SSN uses an independent passphrase key. No session fields include this blob.
    const key = this.passphraseKey(pass, s.version);
    unseal(key, Buffer.from(s.verifier, "base64"));
    return { s, key };
  }
  summary() {
    if (!existsSync(this.file))
      return { version: "", fields: [], organizations: [] };
    const { version, details } = this.load();
    return {
      version,
      fields: Object.keys(details.personal),
      organizations: details.organizations.map((o) => ({
        label: o.organization,
        fields: Object.keys(o),
      })),
    };
  }
  reveal(pass: string): Record<string, unknown> {
    const { s, key } = this.unlock(pass);
    const ssn = unseal(key, Buffer.from(s.secret, "base64"));
    return {
      ...s.details.personal,
      organizations: s.details.organizations,
      ssn,
    };
  }
  save(pass: string, input: any, previous: string) {
    if (existsSync(this.file)) {
      if (this.unlock(pass).s.version !== previous)
        throw Error("Stale version");
    } else if (previous !== "") throw Error();
    const base = pick(input, personal);
    const ssn = pick(input, ["ssn"]).ssn ?? "";
    if (ssn && !/^000\d{6}$/.test(ssn)) throw Error("Test SSNs only");
    if (ssn) base.last4 = ssn.slice(-4);
    if (base.last4 && !/^\d{4}$/.test(base.last4)) throw Error();
    if (
      base.dob &&
      (!/^\d{4}-\d\d-\d\d$/.test(base.dob) ||
        new Date(base.dob).toISOString().slice(0, 10) !== base.dob)
    )
      throw Error();
    if (!Array.isArray(input.organizations) || input.organizations.length > 12)
      throw Error();
    const organizations: Fields[] = input.organizations.map((o: unknown) =>
      pick(o, orgKeys),
    );
    if (
      organizations.some((o) => !o.organization) ||
      new Set(organizations.map((o) => o.organization.toLowerCase())).size !==
        organizations.length
    )
      throw Error();
    const version = randomUUID();
    const key = this.passphraseKey(pass, version);
    const verifier = seal(key, "owner").toString("base64");
    const secret = seal(key, ssn).toString("base64");
    const file = this.file + "." + version;
    writeFileSync(
      file,
      seal(
        this.key,
        JSON.stringify({
          version,
          verifier,
          details: { personal: base, organizations },
          secret,
        }),
      ),
      { flag: "wx", mode: 0o600, flush: true },
    );
    renameSync(file, this.file);
    this.clear();
  }
  remove(pass: string) {
    this.unlock(pass);
    this.clear();
    unlinkSync(this.file);
  }
  clear() {
    clearTimeout(this.timer);
    this.grant = undefined;
  }
  filter() {
    return existsSync(this.file)
      ? scrubber(this.load().details)
      : (text: string) => text;
  }
  review(pass: string, to: string, choice: any) {
    this.clear();
    const { s } = this.unlock(pass);
    if (
      !to ||
      !choice.id ||
      choice.version !== s.version ||
      !Array.isArray(choice.fields) ||
      !choice.fields.length
    )
      throw Error();
    const org =
      choice.org === -1
        ? {}
        : Number.isInteger(choice.org) && s.details.organizations[choice.org];
    if (!org) throw Error();
    const available: Fields = { ...s.details.personal, ...org };
    const fields: Fields = {};
    for (const k of choice.fields) {
      if (typeof k !== "string" || !Object.hasOwn(available, k)) throw Error();
      fields[k] = available[k];
    }
    if (choice.introduce === true && !fields.name)
      throw Error("Name permission required");
    const ticket = randomUUID();
    this.grant = {
      ticket,
      to,
      id: choice.id,
      version: s.version,
      until: Date.now() + 60000,
      snapshot: {
        introduce: choice.introduce === true,
        fields,
        scrub: scrubber(s.details),
      },
    };
    this.timer = setTimeout(() => this.clear(), 60000).unref();
    return ticket;
  }
  consume(ticket: unknown, to: string, id: string) {
    const g = this.grant;
    this.clear();
    if (
      !g ||
      ticket !== g.ticket ||
      to !== g.to ||
      id !== g.id ||
      Date.now() >= g.until ||
      g.version !== this.summary().version
    )
      throw Error();
    return g.snapshot;
  }
}
