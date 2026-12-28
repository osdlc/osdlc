// Prints the skill blocks found in the saved requests. Usage: node report.mjs <log-file> <temp-folder>
import { readFileSync } from "node:fs";

const [log, temp] = process.argv.slice(2);
const blocks = new Set();
for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
  for (const item of JSON.parse(line).input ?? []) {
    for (const part of Array.isArray(item.content) ? item.content : []) {
      if (part.text?.startsWith("<skill>")) blocks.add(part.text.replaceAll(temp, "<tmp>"));
    }
  }
}
console.log(blocks.size > 0 ? [...blocks].join("\n") : "no skill block in any request");
