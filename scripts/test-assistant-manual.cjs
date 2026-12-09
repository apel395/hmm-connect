/* global require, console */
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const esbuild = require("esbuild");

const result = esbuild.buildSync({
  entryPoints: ["src/modules/assistant/manual.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  loader: { ".md": "text" },
});
const manual = { exports: {} };
new Function("module", "exports", result.outputFiles[0].text)(manual, manual.exports);

const { manualTopics, findManualTopic } = manual.exports;
assert.equal(new Set(manualTopics.map((topic) => topic.chapter)).size, 4);
for (const topic of manualTopics) {
  assert.equal(findManualTopic(topic.title), topic, topic.title);
}
const examples = [
  ["How do I create a PR?", "Create Purchase Requisition (PR)", "Create Purchase Requisition"],
  ["Bagaimana cara upload foto receiving?", "Foto Receiving historis", "Save progress & close"],
  ["bagaimana import jurnal?", "Bulk import journal", "template"],
  ["dimana cek general ledger?", "Trial Balance dan General Ledger", "General Ledger"],
  ["laporan low stock", "Inventory Reports dan Stock Movement Summary", "Stock as of"],
  ["Atur POS Settings", "Administration dan POS Settings", "POS Settings"],
  ["Sapa Haji Riau public website", undefined, undefined],
];
for (const [question, title, text] of examples) {
  const topic = findManualTopic(question);
  assert.equal(topic?.title, title, question);
  if (text) assert.ok(topic.answer.includes(text), question);
}
console.log(`Assistant manual passed: ${manualTopics.length} browsable sections across four guides.`);
