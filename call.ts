import { randomUUID } from "node:crypto";

export const seconds = 300;
export const model = "gpt-realtime-mini";
export class Calls {
  key: string;
  dial: (path: string) => Promise<string>;
  hangup: (sid: string) => Promise<void>;
  path?: string;
  sid?: string;
  timer?: NodeJS.Timeout;
  status = "Ready";
  started = 0;
  closeStream?: () => void;
  preflight?: () => Promise<string | undefined>;
  constructor(
    key: string,
    dial: Calls["dial"],
    hangup: Calls["hangup"],
    preflight?: Calls["preflight"],
  ) {
    this.preflight = preflight;
    this.key = key;
    this.dial = dial;
    this.hangup = hangup;
  }
  async start(key: string, body: unknown) {
    if (!this.key || key !== this.key) return 401;
    if (JSON.stringify(body) !== '{"confirm":true}') return 400;
    if (this.path) return 409;
    const path = (this.path = "/media/" + randomUUID());
    this.started = Date.now();
    this.status = "Dialing";
    this.timer = setTimeout(() => void this.stop(), seconds * 1000);
    try {
      if (this.preflight) {
        this.status = "Checking OpenAI access";
        const reason = await this.preflight();
        if (this.path !== path) return 409;
        if (reason) {
          await this.stop(reason);
          return 503;
        }
        this.status = "Dialing";
      }
      const sid = await this.dial(path);
      if (this.path !== path) await this.hangup(sid);
      else this.sid = sid;
      return 201;
    } catch {
      if (path === this.path)
        await this.stop("Dial failed. Check verification and provider setup.");
      return 502;
    }
  }
  attach(path: string, sid: string) {
    if (
      !sid ||
      this.sid !== sid ||
      path !== this.path ||
      this.status !== "Dialing"
    )
      return false;
    this.status = "Connected";
    return true;
  }
  completed(path: string, sid: string, status: string) {
    if (!sid || sid !== this.sid || path !== this.path) return;
    if (
      !["completed", "failed", "busy", "no-answer", "canceled"].includes(status)
    )
      return;
    this.sid = undefined;
    const noAudio = status === "completed" && this.status === "Dialing";
    void this.stop(
      noAudio
        ? "Call ended: audio never connected. Check Twilio stream diagnostics."
        : status,
    );
  }
  async stop(message = "Ended") {
    if (!this.path || this.status === "Stopping") return;
    clearTimeout(this.timer);
    const sid = this.sid;
    const path = this.path;
    this.status = "Stopping";
    this.closeStream?.();
    this.closeStream = undefined;
    this.sid = undefined;
    try {
      if (sid) await this.hangup(sid);
    } catch {
      message = "Unable to verify hangup. Check Twilio.";
    }
    if (path === this.path) {
      this.status = message;
      this.path = undefined;
    }
  }
}

type Send = (event: Record<string, unknown>) => void;
export function bridge(streamSid: string, ai: Send, phone: Send) {
  let item = "",
    bytes = 0,
    heard = 0,
    seq = 0;
  const marks = new Map<string, number>();
  const format = { type: "audio/pcmu" };
  ai({
    type: "session.update",
    session: {
      type: "realtime",
      output_modalities: ["audio"],
      instructions:
        "You are an AI assistant in a synthetic billing role-play. Introduce yourself as AI, ask about a fictional $35 bill increase and request a reference number. Use short English turns. Never request real personal data or agree to an offer.",
      audio: {
        input: {
          format,
          turn_detection: { type: "server_vad", interrupt_response: true },
        },
        output: { format },
      },
    },
  });
  return {
    phone(e: any) {
      if (e.event === "media")
        ai({ type: "input_audio_buffer.append", audio: e.media.payload });
      if (e.event === "mark") {
        const n = marks.get(e.mark.name);
        if (n !== undefined) heard = n;
        marks.delete(e.mark.name);
      }
    },
    ai(e: any) {
      if (e.type === "session.updated") ai({ type: "response.create" });
      if (e.type === "response.output_audio.delta") {
        if (item !== e.item_id) {
          item = e.item_id;
          bytes = heard = 0;
          marks.clear();
        }
        bytes += Buffer.byteLength(e.delta, "base64");
        const name = String(++seq);
        marks.set(name, bytes);
        phone({ event: "media", streamSid, media: { payload: e.delta } });
        phone({ event: "mark", streamSid, mark: { name } });
      }
      if (e.type === "input_audio_buffer.speech_started" && marks.size) {
        phone({ event: "clear", streamSid });
        ai({
          type: "conversation.item.truncate",
          item_id: item,
          content_index: 0,
          audio_end_ms: Math.floor(heard / 8),
        });
        marks.clear();
      }
    },
  };
}
