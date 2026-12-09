/* global require, console, process */
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const esbuild = require("esbuild");

const result = esbuild.buildSync({
  stdin: {
    contents: `
      export * from "./src/modules/assistant/manual";
      export * from "./src/modules/assistant/manualLinks";
      export { visibleNavigation } from "./src/components/navigation/navigationConfig";
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  tsconfig: "tsconfig.app.json",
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
const { visibleNavigation, visibleManualLinks, relatedManualPages } = manual.exports;
const adminLinks = visibleManualLinks(visibleNavigation({ roles: [{ name: "SYSTEM_ADMINISTRATOR" }] }));
const requesterLinks = visibleManualLinks(visibleNavigation({
  roles: [{ name: "REQUESTER", permissions: [{ code: "pr.view" }] }],
}));
const prTopic = findManualTopic("How do I create a PR?").title;
const receivingTopic = findManualTopic("Bagaimana cara upload foto receiving?").title;
const ledgerTopic = findManualTopic("dimana cek general ledger?").title;

assert.deepEqual(relatedManualPages(prTopic, requesterLinks), [
  { title: "Purchase Requisition", url: "/purchase-requisitions" },
]);
assert.deepEqual(relatedManualPages(receivingTopic, requesterLinks), []);
assert.deepEqual(relatedManualPages(ledgerTopic, requesterLinks), []);
assert.deepEqual(relatedManualPages(receivingTopic, adminLinks), [{ title: "Receiving", url: "/receiving" }]);
assert.deepEqual(relatedManualPages(ledgerTopic, adminLinks).map((link) => link.url), ["/journal/general-ledger", "/journal/trial-balance"]);
assert.deepEqual(relatedManualPages("unmapped topic", adminLinks), []);
console.log(`Assistant manual passed: ${manualTopics.length} browsable sections across four guides.`);
