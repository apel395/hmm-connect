/* global localStorage */
/** Navigation regression against actual app shell with synthetic users and routes. */
import assert from 'node:assert/strict';
import {URL} from 'node:url';
import {spawn} from 'node:child_process';
import {writeFile,unlink,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const root=process.cwd(),name=`.qa-navigation-${process.pid}`,port=5195,pause=ms=>new Promise(r=>setTimeout(r,ms));
let server,browser;
const saved=[{path:'/dashboard',title:'Dashboard',pinned:true},...Array.from({length:30},(_,i)=>({path:`/products?search=${i}`,title:'Catering Items',group:undefined,lastActiveAt:i})),{path:'/organization-dimensions?section=departments',title:'Departments'},{path:'/organization-dimensions?section=locations',title:'Locations'},{path:'/journal?status=DRAFT',title:'Journal'},{path:'/journal?status=POSTED',title:'Journal',lastActiveAt:100},{path:'/payments/46?source=ap',title:'Payment #46'},{path:'/payments/47',title:'Payment #47'},{path:'/purchase-orders/7',title:'PO #7'}].map((t,i)=>({...t,id:t.path,lastActiveAt:t.lastActiveAt??i}));
try {
 await writeFile(`${root}/${name}.html`,`<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
 await writeFile(`${root}/${name}.tsx`,`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter,Routes,Route,Link,useLocation,useSearchParams}from'react-router-dom';import{QueryClientProvider,QueryClient}from'@tanstack/react-query';import AppLayout from'./src/layouts/AppLayout';import InventoryPeriodReportPage from'./src/modules/warehouse/inventory/pages/InventoryPeriodReportPage';import FinanceSetupWorkspacePage from'./src/modules/finance/setup/FinanceSetupWorkspacePage';import useAuth from'./src/store/auth';import './src/styles/index.css';import './src/styles/workspaceDensity.css';const restricted=new URLSearchParams(window.location.search).has('restricted');useAuth.setState({user:{id:restricted?2:1,full_name:'QA User',roles:restricted?[{name:'WAREHOUSE',permissions:['inventory.view']}]:[{name:'SYSTEM_ADMINISTRATOR'}]},loading:false,authenticated:true});function Probe(){const route=useLocation();const[params,setParams]=useSearchParams();return <div><h1>Navigation QA</h1><p data-testid="route">{route.pathname+route.search}</p><button onClick={()=>setParams({search:String(Number(params.get('search')||0)+1)})}>Change filter</button><div className="flex gap-3"><Link to="/payments/48">Payment 48</Link><Link to="/payments/49">Payment 49</Link></div></div>}const client=new QueryClient({defaultOptions:{queries:{retry:false}}});createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[restricted?'/inventory':'/products']}><Routes><Route element={<AppLayout/>}><Route path="/inventory/period-report" element={<InventoryPeriodReportPage/>}/><Route path="/finance-setup" element={<FinanceSetupWorkspacePage section="coa"/>}/><Route path="/finance-setup/reports" element={<FinanceSetupWorkspacePage section="reports"/>}/><Route path="*" element={<Probe/>}/></Route></Routes></MemoryRouter></QueryClientProvider>);`);
 server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:root,stdio:'pipe'});
 const fixtureUrl=`http://127.0.0.1:${port}/${name}.html`;
 let serverOutput='';
 for(const stream of [server.stdout,server.stderr]) stream.on('data',data=>{serverOutput=(serverOutput+data).slice(-4000);});
 let ready=false;
 for(let attempt=0;attempt<120&&!ready;attempt++){
  if(server.exitCode!==null)break;
  const response=await globalThis.fetch(fixtureUrl).catch(()=>null);
  ready=Boolean(response?.ok);
  if(!ready)await pause(250);
 }
 assert.ok(ready,`Vite did not serve the navigation fixture. ${serverOutput}`);
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>['xhr','fetch'].includes(route.request().resourceType())?route.fulfill({status:404,body:'API blocked in navigation-only test'}):route.continue());
 await page.addInitScript(tabs=>{if(!localStorage.getItem('navigation-qa-seeded')){localStorage.setItem('hmm-workspace-tabs',JSON.stringify({state:{tabs,closedTabs:[]},version:0}));localStorage.setItem('navigation-expanded','true');localStorage.setItem('navigation-qa-seeded','1');}},saved);
 const go=async suffix=>{await page.goto(`http://127.0.0.1:${port}/${name}.html${suffix||''}`);await page.locator('[data-testid="route"]').waitFor();};
 const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('hmm-workspace-tabs')).state);
 const route=()=>page.locator('[data-testid="route"]').innerText();
 const expectRoute=async value=>{await page.waitForFunction(expected=>document.querySelector('[data-testid="route"]')?.textContent===expected,value);assert.equal(await route(),value);};
 await go();assert.equal((await state()).tabs.length,8,'Legacy filter tabs must consolidate, keeping distinct documents and organization sections');
 assert.equal(await page.getByRole('button',{name:'Expand navigation',exact:true}).count(),0);assert.equal(await page.getByRole('complementary',{name:'Full navigation',exact:true}).count(),0);
 assert.equal((await page.locator('.module-icon-rail').boundingBox()).width,48,'Rail stays narrow despite old expanded preference');
 await page.getByRole('button',{name:'Change filter',exact:true}).click();await page.getByRole('button',{name:'Change filter',exact:true}).click();assert.equal((await state()).tabs.length,8);assert.equal((await state()).closedTabs.length,0,'Filter changes must not become closed documents');
 const purchasing=page.getByRole('button',{name:'Purchasing',exact:true});await purchasing.hover();await page.getByRole('tooltip',{name:'Purchasing',exact:true}).waitFor();
 const before=await page.locator('main').boundingBox();await purchasing.click();const panel=page.getByRole('dialog',{name:'Purchasing',exact:true});await panel.waitFor();assert.equal(await panel.getByRole('link').count(),4);assert.equal((await page.locator('main').boundingBox()).width,before.width,'Launcher must overlay without shifting content');
 if(process.env.QA_SCREENSHOT_DIR){await mkdir(process.env.QA_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:`${process.env.QA_SCREENSHOT_DIR}/module-launcher.png`});}
 await page.keyboard.press('Escape');assert.equal(await page.getByRole('dialog').count(),0);await purchasing.click();await page.getByRole('dialog').getByRole('link',{name:'Receiving',exact:true}).click();await expectRoute('/receiving');assert.equal(await page.getByRole('dialog').count(),0);
 assert.equal(await page.getByRole('navigation',{name:'Purchasing menus',exact:true}).count(),0);
 await page.getByRole('button',{name:'Purchasing modules',exact:true}).click();
 const top=page.getByRole('menu',{name:'Purchasing modules',exact:true});assert.equal(await top.getByRole('menuitem').count(),4);
 await top.getByRole('menuitem',{name:'Purchase Order',exact:true}).click();await expectRoute('/purchase-orders');
 await page.getByRole('button',{name:/^Open tabs \(/}).click();await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Find open tab');await page.keyboard.type('Payment #46');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expectRoute('/payments/46?source=ap');
 await page.getByRole('button',{name:/^Open tabs \(/}).click();await page.getByRole('menuitem',{name:'Close Payment #47',exact:true}).click();await expectRoute('/payments/46?source=ap');assert.equal((await state()).tabs.some(t=>t.path==='/payments/47'),false);
 if(process.env.QA_SCREENSHOT_DIR)await page.screenshot({path:`${process.env.QA_SCREENSHOT_DIR}/open-tabs.png`});
 await page.keyboard.press('Escape');await page.getByRole('button',{name:/^Open tabs \(/}).click();await page.getByRole('menuitem',{name:'Close current tab',exact:true}).click();assert.equal((await state()).tabs.some(t=>t.path==='/payments/46?source=ap'),false);
 await page.getByRole('button',{name:/^Open tabs \(/}).click();await page.getByRole('menuitem',{name:/^Reopen last closed/}).click();await expectRoute('/payments/46?source=ap');
 await page.getByRole('button',{name:'Back and close current tab',exact:true}).click();await page.keyboard.press('Control+Shift+T');await expectRoute('/payments/46?source=ap');
 await page.getByRole('link',{name:'Payment 48',exact:true}).click();await expectRoute('/payments/48');await page.waitForFunction(()=>JSON.parse(localStorage.getItem('hmm-workspace-tabs')).state.tabs.some(t=>t.path==='/payments/48'));await page.getByRole('link',{name:'Payment 49',exact:true}).click();await expectRoute('/payments/49');await page.waitForFunction(()=>JSON.parse(localStorage.getItem('hmm-workspace-tabs')).state.tabs.some(t=>t.path==='/payments/49'));assert.ok((await state()).tabs.some(t=>t.path==='/payments/48'));assert.ok((await state()).tabs.some(t=>t.path==='/payments/49'),'Different documents must retain separate tabs');
 await page.getByRole('button',{name:/^Open tabs \(/}).click();await page.getByRole('menuitem',{name:'Close other tabs',exact:true}).click();assert.equal((await state()).tabs.length,2);await expectRoute('/payments/49');
 await page.getByRole('button',{name:/^Open tabs \(/}).click();await page.getByRole('menuitem',{name:'Close all tabs',exact:true}).click();await expectRoute('/dashboard');assert.equal((await state()).tabs.length,1);assert.equal(await page.getByRole('button',{name:'Back and close current tab',exact:true}).isDisabled(),true);
 for(const width of [390,320,768]){
  await page.setViewportSize({width,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`Navigation must fit ${width}px`);
  await page.getByRole('button',{name:'Open modules',exact:true}).click();await page.getByRole('dialog',{name:'Modules',exact:true}).waitFor();await page.getByRole('dialog').getByRole('button',{name:'Inventory',exact:true}).click();await page.getByRole('dialog',{name:'Inventory',exact:true}).getByRole('link',{name:'Stock Movement',exact:true}).click();await expectRoute('/inventory/movements');assert.equal(await page.getByRole('dialog').count(),0);
  await page.getByRole('button',{name:'Inventory modules',exact:true}).click();await page.getByRole('menuitem',{name:'Stock',exact:true}).click();await expectRoute('/inventory');
 }
 if(process.env.QA_SCREENSHOT_DIR)await page.screenshot({path:`${process.env.QA_SCREENSHOT_DIR}/navigation-mobile.png`});
 const restricted=await browser.newPage({viewport:{width:1440,height:1000}});restricted.on('pageerror',e=>errors.push(e.message));await restricted.route('**/*',r=>['xhr','fetch'].includes(r.request().resourceType())?r.fulfill({status:404,body:'Blocked'}):r.continue());
 await restricted.goto(`http://127.0.0.1:${port}/${name}.html?restricted=1`);await restricted.locator('[data-testid="route"]').waitFor();assert.equal(await restricted.getByRole('button',{name:'Finance',exact:true}).count(),0);assert.equal(await restricted.getByRole('button',{name:'Administration',exact:true}).count(),0);assert.equal(await restricted.getByRole('button',{name:'Purchasing',exact:true}).count(),0);
 await restricted.getByRole('button',{name:'Inventory',exact:true}).click();const allowed=restricted.getByRole('dialog');assert.equal(await allowed.getByRole('link').count(),5,'warehouse role sees inventory.view links only');assert.equal(await allowed.getByRole('link',{name:'Store Request',exact:true}).count(),0);await restricted.keyboard.press('Escape');
 await page.setViewportSize({width:1440,height:1000});await page.reload();assert.equal((await page.locator('.module-icon-rail').boundingBox()).width,48);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const account={id:1,account_code:'100-110',account_name:'Bank',account_type:'ASSET',account_subtype:'BANK',parent_account_id:null,normal_balance:'DEBIT',cash_flow_category:'OPERATING',is_posting:true,is_active:true,is_system:false,children:[]};
 await page.route('**/chart-of-accounts**',route=>route.fulfill({json:{items:[account],total_items:1,total_pages:1}}));
 await page.route('**/chart-of-accounts/{tree,lookup}**',route=>route.fulfill({json:[account]}));
 await page.getByRole('button',{name:'Administration',exact:true}).click();
 await page.getByRole('dialog',{name:'Administration',exact:true}).getByRole('link',{name:'Finance Setup',exact:true}).click();
 await page.getByRole('heading',{name:'Chart of Accounts',exact:true}).waitFor();
 assert.equal(await page.getByRole('heading',{name:'Finance Setup',exact:true}).count(),0,'the outer module has no duplicate heading');
 const setup=page.getByRole('navigation',{name:'Finance Setup workspace'});
 assert.equal(await page.locator('.module-topbar').getByRole('navigation',{name:'Finance Setup workspace'}).count(),1);
 assert.equal(await setup.getByRole('link',{name:'Chart of Accounts',exact:true}).getAttribute('aria-current'),'page');
 const bank=page.getByRole('cell',{name:'BANK',exact:true}).first();
 await bank.waitFor();
 assert.equal(await bank.evaluate(el=>getComputedStyle(el).fontSize),'10px');
 assert.equal(await bank.locator('[data-badge-variant]').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(243, 244, 246)');
 await page.setViewportSize({width:390,height:844});
 await setup.getByRole('combobox',{name:'Finance Setup section'}).selectOption('/finance-setup/reports');
 await page.getByRole('heading',{name:'Report Setup',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
 const totals={opening_value:15000,in_value:5000,out_value:0,closing_value:20000,opening_quantity:3,receiving_quantity:1,closing_quantity:4};
 const accounts=[{account_id:3,account_code:'100-300-100',account_name:'Food Inventory',stock_lines:51,totals,by_uom:[]}];
 await page.route('**/inventory/period-report?**',route=>{
  const params=new URL(route.request().url()).searchParams;
  return route.fulfill({json:params.get('view')==='summary'?{total_items:51,accounts,totals,by_uom:[]}:
   {items:[{...totals,id:1,product_id:1,product_code:params.get('page')==='2'?'ITEM-002':'ITEM-001',product_name:'Test stock',warehouse_id:1,warehouse:'Main',uom:'KG'}],total_items:51,total_pages:2}});
 });
 await page.getByRole('button',{name:'Open modules',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Inventory',exact:true}).click();
 await page.getByRole('dialog').getByRole('link',{name:'Stock Movement Summary',exact:true}).click();
 const group=page.getByRole('button',{name:/100-300-100/});
 await group.click();
 const first=page.getByRole('link',{name:'ITEM-001',exact:true});
 await first.waitFor();
 const mobileSize=await first.evaluate(link=>parseFloat(getComputedStyle(link).fontSize));
 assert.ok(mobileSize>10,'inventory retains mobile reading size');
 await page.setViewportSize({width:1440,height:1000});
 assert.equal(await first.evaluate(link=>getComputedStyle(link).fontSize),'10px','stock movement report inherits dense inventory typography');
 await page.getByRole('button',{name:'Next',exact:true}).click();
 await page.getByRole('link',{name:'ITEM-002',exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS: compact rail, tooltip, icon launcher, module picker, permissions, legacy tab consolidation, distinct documents, search/switch/close/reopen/back, keyboard and 320/390/768px mobile, and compact Finance Setup and Inventory fixtures.');
} finally {await browser?.close();server?.kill();await Promise.all([unlink(`${root}/${name}.html`).catch(()=>{}),unlink(`${root}/${name}.tsx`).catch(()=>{})]);}
