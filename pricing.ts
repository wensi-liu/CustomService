// One verified rate card per voice model. Estimates are copied onto each
// attempt at creation so a later price or model change never rewrites history.
export type Rates = {
  minute: number;
  audioIn: number;
  audioOut: number;
  textIn: number;
  textOut: number;
};
export const model = "gpt-realtime-mini";
// Dollars: Twilio per started minute, OpenAI per million tokens.
export const rates: Record<string, Rates> = {
  "gpt-realtime-mini": {
    minute: 0.0184,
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
