// Bounded public messages and compact tool metadata; no task control.
export function publicTimeline(items: unknown[], maxBytes = 32768) {
    const output: Record<string, unknown>[] = [];
    let bytes = 2;
    let truncated = false;
    for (const entry of items) {
        if (!entry || typeof entry !== "object")
            continue;
        const raw = entry as Record<string, unknown>;
        const item = (raw.item || raw) as Record<string, unknown>;
        const type = item.type;
        let value: Record<string, unknown>;
        if (type === "user_message" || type === "assistant_message") {
            value = { type, text: typeof item.text === "string" ? item.text : "", messageId: item.messageId || item.clientMessageId, seq: raw.seqStart };
        }
        else if (type === "tool_call") {
            value = { type, name: item.name, status: item.status, seq: raw.seqStart };
        }
        else
            continue;
        const size = Buffer.byteLength(JSON.stringify(value)) + 1;
        if (bytes + size > maxBytes) {
            truncated = true;
            if (typeof value.text === "string") {
                let text = value.text;
                while (text.length && bytes + Buffer.byteLength(JSON.stringify(value)) + 1 > maxBytes) {
                    text = text.slice(0, Math.floor(text.length / 2));
                    value.text = text;
                }
                if (bytes + Buffer.byteLength(JSON.stringify(value)) + 1 <= maxBytes)
                    output.push(value);
            }
            break;
        }
        output.push(value);
        bytes += size;
    }
    return { items: output, truncated };
}
