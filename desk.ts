import { Menu, describe } from "./menu.ts";
import { validatedFigures } from "./aetna.ts";
import type { Profile, Snapshot } from "./profile.ts";
import { control } from "./web.ts";
import { models, liveModel, quoteFor } from "./pricing.ts";
import { sameKey, seconds, type Calls } from "./call.ts";
import { refusal, type History } from "./history.ts";
export async function desk(
  db: History,
  calls: Calls,
  to: string,
  path: string,
  key: string,
  data: Record<string, unknown>,
  profile?: Profile,
) {
  if (!sameKey(key, calls.key)) return { code: 401 };
  const id = String(data.id ?? "");
  if (profile && path.startsWith("/profile/")) {
    if (calls.path) return { code: 409 };
    const pass = String(data.pass ?? "");
    try {
      if (path === "/profile/status")
        return { code: 200, profile: profile.summary() };
      if (path === "/profile/reveal")
        return { code: 200, values: profile.reveal(pass) };
      if (path === "/profile/save")
        profile.save(pass, data.values, String(data.version ?? ""));
      else if (path === "/profile/delete") profile.remove(pass);
      else if (path === "/profile/review") {
        db.get(id);
        if (data.to !== to) return { code: 409 };
        return { code: 200, ticket: profile.review(pass, to, data) };
      } else return { code: 404 };
      return { code: 200, profile: profile.summary() };
    } catch {
      return { code: 403 };
    }
  }
  if (path === "/review-reply" || path === "/track" || path === "/attachment") {
    if (calls.path) return { code: 409 };
    try {
      if (path === "/attachment")
        return { code: 200, file: db.attachment(id, String(data.item)) };
      if (path === "/review-reply") db.review(id, data, profile?.filter());
      else db.track(id, data, profile?.filter());
      return { code: 200 };
    } catch {
      return { code: 400 };
    }
  }
  if (path === "/aetna") {
    if (calls.path) return { code: 409 };
    if (data.reviewed !== true) return { code: 400 };
    try {
      const c = db.get(id);
      c.aetna = validatedFigures(data.figures);
      db.save(c);
      return { code: 200 };
    } catch {
      return { code: 400 };
    }
  }
  if (path === "/review-memory") {
    if (calls.path) return { code: 409 };
    try {
      db.checkpoint(id, data, profile?.filter() ?? ((s) => s));
      return { code: 200 };
    } catch (e) {
      return refusal(e, 409);
    }
  }
  if (path === "/history") {
    const filter = profile?.filter() ?? ((s) => s);
    return { code: 200, cases: db.list().map((c) => db.preview(c, filter)) };
  }
  if (path === "/withdraw") {
    try {
      calls.journal?.withdraw();
    } catch {
      // Transcription is already off. A failed write must not keep the call up.
      console.warn("Could not record the withdrawal");
    }
    await calls.stop("Transcription stopped by owner");
    return { code: 200 };
  }
  if (
    ["/create", "/note", "/delete", "/simulate", "/confirm-test"].includes(path)
  ) {
    if (calls.path) return { code: 409 };
    const filter = profile?.filter() ?? ((s: string) => s);
    if (path === "/create")
      return { code: 200, id: db.create(filter(String(data.name ?? ""))).id };
    if (path === "/delete") {
      db.remove(id);
      return { code: 200 };
    }
    if (path === "/note") {
      db.note(id, filter(String(data.note ?? "")));
      return { code: 200 };
    }
    const simulation = path === "/simulate";
    const selected = simulation
      ? undefined
      : models.find((name) => quoteFor(name, seconds, to).id === data.quote);
    const preview = simulation ? undefined : db.preview(db.get(id), filter);
    if (
      !simulation &&
      (!to ||
        data.confirm !== true ||
        data.context !== preview?.context ||
        !selected ||
        (selected === liveModel &&
          (data.menu === true || data.ticket !== undefined)) ||
        !!preview?.memory.issues.length ||
        typeof data.consent !== "boolean")
    )
      return { code: 409 };
    const menu = data.menu === true;
    if (
      menu &&
      !simulation &&
      (data.consent !== true || data.ticket !== undefined)
    )
      return { code: 409 };
    let snapshot: Snapshot = { fields: {}, scrub: filter };
    if (data.ticket !== undefined) {
      if (simulation || !profile) return { code: 403 };
      try {
        snapshot = profile.consume(data.ticket, to, id);
      } catch {
        return { code: 403 };
      }
    }
    profile?.clear();
    const log = (calls.journal = db.begin(
      id,
      simulation ? "simulation" : "phone",
      simulation || data.consent === true,
      snapshot,
      false,
      selected,
    ));
    if (menu) log.navigate("Listening for menu");
    if (simulation && menu) {
      const tree = new Menu();
      const prompts = [
        "For appointments press one. For billing press two.",
        "Please hold for the next available agent.",
        "[Music]",
        "Billing, how may I help you?",
      ];
      prompts.forEach((text, i) =>
        setTimeout(
          () => {
            if (calls.journal !== log || log.call.ended) return;
            log.turn("prompt" + i, "Billing", text);
            const decision = tree.hear(text);
            log.navigate(describe(decision));
            if (decision === "speak")
              log.turn(
                "greeting",
                "Assistant",
                "I’m an AI assistant. Can you explain this $35 increase?",
              );
          },
          (i + 1) * 1100,
        ).unref(),
      );
    } else if (simulation) {
      const script = [
        log.memory.includes("H123")
          ? "I’m an AI assistant following up on reference H123. Has the credit been restored?"
          : "I’m an AI assistant. Can you explain this $35 increase?",
        "The insurer reversed a credit. Your reference is H123.",
        "Could you email the written proposal and confirm the delivery date? I cannot accept an offer.",
        "We'll email the proposal within three business days.",
      ];
      script.forEach((text, i) =>
        setTimeout(
          () => {
            if (calls.journal === log)
              log.turn(
                String(i + 1),
                i % 2 === 1 ? "Billing" : "Assistant",
                text,
              );
          },
          (i + 1) * 1500,
        ).unref(),
      );
    }
  }
  return control(calls, to, path, key);
}
