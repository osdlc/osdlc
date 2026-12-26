// A stand-in for the model's Responses API: it saves each request body and answers "ok".
// Usage: node model.mjs <log-file> <port-file>
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const [log, portFile] = process.argv.slice(2);

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    if (request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    appendFileSync(log, `${Buffer.concat(chunks).toString()}\n`);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, fields) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    send("response.created", { response: { id: "probe" } });
    send("response.output_item.done", {
      output_index: 0,
      item: {
        type: "message",
        role: "assistant",
        id: "probe-message",
        content: [{ type: "output_text", text: "ok" }],
      },
    });
    send("response.completed", {
      response: { id: "probe", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    });
    response.end();
  });
});
server.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(server.address().port)));
