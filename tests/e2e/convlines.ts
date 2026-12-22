// The planted JSONL lines of a pi session file [lc64 F6a]. The EXACT shapes the server's parser reads
// (src/server/threadparse.ts, src/server/threadtool.ts): a user turn, an assistant turn, an assistant toolCall block, the SENT marker
// (`custom` with `customType:"intercom_sent"`) and the RECEIVED marker (`custom_message` with `customType:"intercom_message"`).
// The ids match TIMELINE_MSG_ID_RE and the names TIMELINE_NAME_RE (src/shared/timeline.ts); a conversation name is `<session>.<role>`.
// Every line is one JSON object + "\n": the file is a plain `.jsonl` under the harness home's sessions root (0600).
const iso = (): string => new Date().toISOString();
/** The stamp of a line: NOW, or the given epoch ms (the activity e2e plants lines in the past). */
const isoAt = (at?: number): string => new Date(at ?? Date.now()).toISOString();

/** A user turn (the parser's "you" entry). */
export const userLine = (text: string, at?: number): string =>
  JSON.stringify({ type: "message", timestamp: isoAt(at), message: { role: "user", content: text } }) + "\n";

/** An assistant turn with one text block (the parser's "assistant" entry). */
export const asstLine = (text: string, at?: number): string =>
  JSON.stringify({ type: "message", timestamp: isoAt(at), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

/** An assistant turn with ONE toolCall block (the parser's tool entry: the name and a gist of the arguments: read/edit/write -> path, bash -> command). */
export const toolCallLine = (name: string, args: Record<string, unknown>, at?: number): string =>
  JSON.stringify({ type: "message", timestamp: isoAt(at), message: { role: "assistant", content: [{ type: "toolCall", name, arguments: args }] } }) + "\n";

/** The SENT marker: the sender's OWN proof that it sent `id` to `to` (the pair that confirms a received message). */
export const sentMarker = (id: string, to: string, text: string): string =>
  JSON.stringify({ type: "custom", timestamp: iso(), customType: "intercom_sent", data: { messageId: id, to, message: { text } } }) + "\n";

/** The RECEIVED marker: the receiver's file records the message `id` from `fromName` (without a sent marker it stays unconfirmed). */
export const recvMarker = (id: string, fromName: string, text: string): string =>
  JSON.stringify({ type: "custom_message", timestamp: iso(), customType: "intercom_message", display: true, details: { from: { name: fromName }, message: { id, content: { text } } } }) + "\n";
