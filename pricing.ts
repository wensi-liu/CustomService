import { createHash } from "node:crypto";

// One verified rate card per voice model. Estimates are copied onto each
// attempt at creation so a later price or model change never rewrites history.
export type Rates = {
  activeMinute?: number;
  minute: number;
  detection: number;
  audioIn: number;
  audioOut: number;
  textIn: number;
  textOut: number;
};
export const model = "gpt-realtime-2.1-mini";
export const liveModel = "gpt-live-1.2";
export const models = [model, "gpt-realtime-2.1", liveModel] as const;
export function endpoint(name: string) {
  ratesFor(name);
  return name === liveModel
    ? "wss://api.openai.com/v1/live/sessions"
    : "wss://api.openai.com/v1/realtime?model=" + name;
}
// Dollars: Twilio per started minute and per answering-machine detection, OpenAI per million tokens.
export const rates: Record<string, Rates> = {
  "gpt-realtime-2.1": {
    minute: 0.0184,
    detection: 0.0075,
    audioIn: 32,
    audioOut: 64,
    textIn: 4,
    textOut: 24,
  },
  [liveModel]: {
    minute: 0.0184,
    detection: 0.0075,
    activeMinute: 0.05,
    audioIn: 0,
    audioOut: 0,
    textIn: 0,
    textOut: 0,
  },
  "gpt-realtime-2.1-mini": {
    minute: 0.0184,
    detection: 0.0075,
    audioIn: 10,
    audioOut: 20,
    textIn: 0.6,
    textOut: 2.4,
  },
};
// Fail closed. Adding full Realtime means adding its confirmed published rates.
export function ratesFor(name: string): Rates {
  const card = Object.hasOwn(rates, name) ? rates[name] : undefined;
  if (!card) throw Error("No verified pricing for " + name);
  return { ...card };
}
// What the owner reviews before paying. The id covers every input as well as
// the wording, so a changed price, limit or destination voids an old approval.
export function quoteFor(name: string, seconds: number, to: string) {
  const card = ratesFor(name);
  const minutes = seconds / 60;
  // Half listening, half speaking: 600 input and 1,200 output tokens a minute.
  const voice =
    card.activeMinute ?? (300 * card.audioIn + 600 * card.audioOut) / 1e6;
  const total = minutes * (card.minute + voice) + card.detection;
  const text =
    `${to} · ${name} · ${minutes} min limit · estimated ` +
    `$${(Math.ceil(total * 100) / 100).toFixed(2)} for ${minutes} min ` +
    (card.activeMinute
      ? "including active audio during ringing and holds, plus fees"
      : "plus context and fees");
  const id = createHash("sha256")
    .update(JSON.stringify([to, name, seconds, card, text]))
    .digest("hex");
  return { id, text };
}

// For old archives only. Never expose retired models as selectable quotes.
export function historicalRates(name: string): Rates {
  const base = { minute: 0.0184, detection: 0.0075 };
  if (name === "gpt-realtime-mini")
    return { ...base, audioIn: 10, audioOut: 20, textIn: 0.6, textOut: 2.4 };
  if (name === "gpt-realtime")
    return { ...base, audioIn: 32, audioOut: 64, textIn: 4, textOut: 16 };
  return ratesFor(name);
}
