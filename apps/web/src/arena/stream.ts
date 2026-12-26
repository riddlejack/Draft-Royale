/** Reads a live connection to its end, handing over each message. Used with fetch because EventSource cannot send who is asking. */
export async function readEvents(response: Response, onData: (data: string) => void) {
  if (!response.ok || !response.body) throw new Error("Stream unavailable");
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true }).replace(/\r/g, "");
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      buffer = buffer.slice(end + 2);
      if (data) onData(data);
    }
  }
}
