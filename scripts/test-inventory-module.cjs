/* global require, __dirname, console, process, global */
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const req = require("node:module").createRequire(root + "/package.json");
const sourceFile = "src/modules/warehouse/inventory/pages/InventoryPeriodReportPage.tsx";
const source = fs.readFileSync(path.join(root, sourceFile), "utf8");

for (const token of [
  "DataWorkspace",
  "WorkspaceFilters",
  "ModuleSummary",
  "Loading",
  "Empty",
  "FORM_UI",
  "warehouseErrorMessage",
]) {
  assert.ok(source.includes(token), `Stock Movement Summary uses shared ${token}`);
}
assert.ok(source.includes('["inventory-period-report"'), "period report query key is preserved");
assert.ok(source.includes('"/inventory/period-report"'), "period report endpoint is preserved");
assert.ok(source.includes("ExportButton"), "filtered Excel export is preserved");
assert.ok(source.includes('scope="filtered"'), "filtered export scope is preserved");
assert.ok(source.includes('format="excel"'), "Excel export format is preserved");
assert.ok(source.includes("InventoryPrintButton"), "authenticated report print is preserved");
assert.ok(source.includes("buildPeriodReport("), "print and Excel share one report definition");
assert.ok(!source.includes("XLSX.utils.book_new"), "multi-sheet workbook builder is removed");
assert.ok(!source.includes("quantity_totals_by_uom.map"), "per-UOM arithmetic strip is removed from the UI");

const items = Array.from({ length: 52 }, (_, index) => ({
    id: index + 1,
    product_id: index + 1,
    product_code: `TEST-${index + 1}`,
    product_name: `Stock item ${index + 1}`,
    warehouse_id: 1,
    warehouse: "Main Warehouse",
    uom: "PCS",
    inventory_account_code: index < 51 ? "100-300-100" : "100-300-200",
    inventory_account_name: index < 51 ? "Food Inventory" : "Beverage Inventory",
    closing_quantity: 1,
    closing_value: 10,
}));
const movementTotals = count => ({
  totals: { closing_quantity: count, closing_value: count * 10 },
  by_uom: [{ uom: "PCS", totals: { closing_quantity: count, closing_value: count * 10 } }],
});
const summary = {
  total_items: 52,
  ...movementTotals(52),
  accounts: [
    { account_id: 10, account_code: "100-300-100", account_name: "Food Inventory", stock_lines: 51, ...movementTotals(51) },
    { account_id: null, account_code: null, account_name: null, stock_lines: 1, ...movementTotals(1) },
  ],
};
const foodRows = items.slice(0, 51);
const accountPages = {
  "10-1": { items: foodRows.slice(0, 50), total_items: 51, total_pages: 2 },
  "10-2": { items: foodRows.slice(50), total_items: 51, total_pages: 2 },
  "null-1": { items: items.slice(51), total_items: 1, total_pages: 1 },
};
const requests = [];
global.inventoryReportMock = (url, { params }) => {
  assert.equal(url, "/inventory/period-report");
  requests.push(params);
  return params.view === "summary" ? summary : accountPages[`${params.account_id ?? null}-${params.page}`];
};

const componentStub = "import React from 'react';export default p=>React.createElement('div',null,p.children,p.title,p.message,p.label,p.value);";
const stubs = {
  "@tanstack/react-query": `
    export const useQueryClient=()=>({invalidateQueries:()=>{}});
    const cache = new Map();
    export const useQuery=({queryKey,queryFn,enabled=true})=>{
      const [name,,view,account,page] = queryKey;
      const base={isLoading:false,isError:false,isFetching:false,error:null,refetch:async()=>{}};
      if(name==='inventory-period-warehouses') return {...base,data:[{id:1,code:'WH',name:'Warehouse'}]};
      if(name==='inventory-coa-filter') return {...base,data:[{id:10,account_number:'100-300-100',account_name:'Food Inventory'}]};
      if(!enabled) return base;
      const key=JSON.stringify(queryKey);
      if(!cache.has(key)) { cache.set(key,true); void queryFn({}); }
      return {...base,data:view==='summary'? ${JSON.stringify(summary)} : ${JSON.stringify(accountPages)}[account+'-'+page]};
    };
  `,
  "react-router-dom": "export const Link=({children})=>(children);",
  sonner: "export const toast={error:()=>{}};",
  "@/api/client": "export default {get:async(url,config)=>({data:globalThis.inventoryReportMock(url,config)})};",
  "@/modules/master/warehouses/api/warehouseApi": "export const warehouseApi={list:async()=>({data:[]})};",
  "@/utils/inventoryPrint": "export const collectReportPages=async()=>({items:[],summary:{}});export const printCell=(value,raw)=>({value,raw});export const printMoney=v=>String(v??0);export const printNumber=v=>String(v??0);export const renderInventoryPrint=()=>'<html></html>';",
  "@/utils/exportPrintTables": "export const exportTablesToExcel=()=>{};export const printExcelFileName=v=>String(v);",
  "@/store/auth": "export default selector=>selector({user:{full_name:'Tester',username:'tester'}});",
  "@/utils/dateConstraints": "export const todayLocal=()=>'2026-11-25';",
  "@/components/common/ReportActions": "export const ExportButton=()=>null;",
  "@/components/print/InventoryPrintButton": componentStub,
  "@/components/reports/ReportUnitButtons": componentStub,
  "@/components/common/ModuleSummary": componentStub,
  "@/components/workspace/DataWorkspace": `import React from 'react';export default p=>React.createElement('div',null,p.children);export const WorkspaceFilters=p=>React.createElement('div',null,p.context,p.children);`,
  "@/config/formUi": "export const FORM_UI={controlBase:'control',density:{compact:{control:'compact'}}};",
  "@/modules/warehouse/errors": "export const warehouseErrorMessage=e=>String(e);",
  "@/components/ui/Card": componentStub,
  "@/components/ui/Button": "import React from 'react';export default ({children,onClick,disabled})=>React.createElement('button',{onClick,disabled},children);",
  "@/components/ui/Empty": componentStub,
  "@/components/ui/Loading": componentStub,
};

async function render() {
  const result = await req("esbuild").build({
    absWorkingDir: root,
    entryPoints: [sourceFile],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    external: ["react", "react/jsx-runtime"],
    plugins: [{
      name: "inventory-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /^@\/components\/datatable\/Pagination$/ }, () => ({
          path: path.join(root, "src/components/datatable/Pagination.tsx"),
        }));
        builder.onResolve({ filter: /^@\/|^react-router-dom$|^sonner$|^@tanstack\/react-query$/ }, (args) => ({ path: args.path, namespace: "fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => {
          const contents = stubs[args.path] || componentStub;
          return { loader: "js", contents };
        });
      },
    }],
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0].text)(req, module, module.exports);
  const React = req("react");
  const renderer = req("react-test-renderer");
  global.IS_REACT_ACT_ENVIRONMENT = true;
  let tree;
  await renderer.act(async () => {
    tree = renderer.create(React.createElement(module.exports.default));
  });
  const text = JSON.stringify(tree.toJSON());
  assert.ok(!text.includes("BALL:"), "UOM arithmetic totals do not render in the page");
  assert.ok(!text.includes("= 22"), "UOM closing arithmetic does not render in the page");
  assert.ok(text.includes("Stock Movement Summary"), "report heading still renders");
  assert.ok(text.includes("Food Inventory"), "the Inventory COA picker shows account names");
  const byAccount = name => tree.root.findAllByType("button")
    .find(button => button.props["aria-expanded"] !== undefined && button.findAllByType("span").some(span => span.children.some(child => typeof child === "string" && child.includes(name))));
  const pagination = () => tree.root.findByType("nav");
  const pageButton = name => pagination().findAllByType("button").find(button => button.props.children === name);
  const hasItem = name => JSON.stringify(tree.toJSON()).includes(`Stock item ${name}"`);
  const openingAccount = byAccount("Food Inventory");
  const otherAccount = byAccount("Unmapped inventory account");
  assert.equal(openingAccount.props["aria-expanded"], false);
  assert.ok(!hasItem(1), "account rows start collapsed");
  assert.deepEqual(requests.map(request => request.view), ["summary"]);
  await renderer.act(async () => openingAccount.props.onClick());
  assert.equal(openingAccount.props["aria-expanded"], true);
  assert.ok(hasItem(1) && hasItem(50));
  assert.ok(!hasItem(51));
  assert.ok(pageButton("Previous").props.disabled);
  await renderer.act(async () => pageButton("Next").props.onClick());
  assert.ok(!hasItem(1) && hasItem(51));
  assert.ok(pageButton("Next").props.disabled);
  await renderer.act(async () => otherAccount.props.onClick());
  assert.ok(hasItem(51) && hasItem(52), "accounts open independently");
  await renderer.act(async () => openingAccount.props.onClick());
  assert.ok(!hasItem(51) && hasItem(52), "closing an account hides only its own rows");
  assert.deepEqual(requests.slice(1).map(request => [request.view, request.account_id, request.page, request.page_size]), [
    ["account", 10, 1, 50], ["account", 10, 2, 50], ["account", undefined, 1, 50],
  ]);
  const totals = tree.root.findByType("tfoot");
  assert.ok(JSON.stringify(totals.findAllByType("td").map(cell => cell.props.children)).includes('"520"'),
    "grand closing value includes all pages and closed accounts");
  await renderer.act(async () => tree.unmount());
}

(async () => {
  await render();
  console.log("Inventory module PASS: independent COA expansion, account pagination, and full-report totals.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
