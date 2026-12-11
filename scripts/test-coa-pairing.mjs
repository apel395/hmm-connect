import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(`${root}/package.json`);
const { build } = req("esbuild");

const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/modules/master/products/coaPairing.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
});
const mod = { exports: {} };
new Function("module", "exports", "require", result.outputFiles[0].text)(mod, mod.exports, req);
const { pairedAccount } = mod.exports;

const accounts = [
  { id: 167, account_code: "100-300-100", account_name: "Inv Makanan" },
  { id: 177, account_code: "100-300-500", account_name: "Inv Minuman" },
  { id: 187, account_code: "100-300-700", account_name: "Inv Material" },
  { id: 197, account_code: "100-300-800", account_name: "Persedian Bahan Bakar" },
  { id: 37, account_code: "500-100-100", account_name: "Beban Pokok Makanan" },
  { id: 39, account_code: "500-100-102", account_name: "Beban Pokok Minuman" },
  { id: 40, account_code: "500-100-999", account_name: "Beban Pokok Lainnya" },
  { id: 38, account_code: "500-100-101", account_name: "Beban Pokok Langsung" },
];
const byId = (id) => accounts.find((account) => account.id === id);
const inventory = accounts.filter((account) => account.account_code.startsWith("100-300-"));

const find = (id) => pairedAccount(byId(id), inventory);
assert.equal(find(37).id, 167, "Beban Pokok Makanan -> Inv Makanan");
assert.equal(find(39).id, 177, "Beban Pokok Minuman -> Inv Minuman");
assert.equal(find(40), undefined, "generic Lainnya must not guess a category");
assert.equal(find(38), undefined, "generic Langsung must not guess a category");
assert.equal(pairedAccount(undefined, inventory), undefined);

console.log("COA pairing PASS: expense category names the inventory account; generic buckets never guess.");
