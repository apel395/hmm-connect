import { Link } from "react-router-dom";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import PageHeader from "@/components/common/PageHeader";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import PrintPreviewButton from "@/components/print/PrintPreviewButton";
import Badge from "@/components/ui/Badge";
import api from "@/api/client";
import FiscalWorkspaceHeader from "../FiscalWorkspaceHeader";

type FiscalPeriod = {
  id:number;
  fiscal_year:number;
  fiscal_month:number;
  period_name:string;
  start_date:string;
  end_date:string;
  is_open:boolean;
  is_closed:boolean;
  allow_backdated_entries?:boolean;
  closing_journal_ids?:number[];
};

const currentYear = new Date().getFullYear();
const input = "h-10 rounded-md border border-slate-300 bg-white px-3 text-sm";

export default function FiscalPeriodsPage({ embedded = false }: { embedded?: boolean }){
  const qc=useQueryClient();
  const [year,setYear]=useState(currentYear);
  const periods=useQuery({
    queryKey:["fiscal-periods",year],
    queryFn:async()=>(await api.get<FiscalPeriod[]>("/fiscal-periods",{params:{fiscal_year:year}})).data,
  });
  const initialized=(periods.data?.length??0)>0;
  const openCount=useMemo(()=>periods.data?.filter(row=>row.is_open&&!row.is_closed).length??0,[periods.data]);

  const initialize=useMutation({
    mutationFn:async()=> (await api.post("/fiscal-periods/initialize-year",{fiscal_year:year})).data,
    onSuccess:(data:any)=>{toast.success(data.message||`Accounting year ${year} initialized`);qc.invalidateQueries({queryKey:["fiscal-periods"]})},
    onError:(error:any)=>toast.error(error.response?.data?.detail||"Accounting year could not be initialized"),
  });
  const [closingPeriod,setClosingPeriod]=useState<FiscalPeriod|null>(null);
  const closingDocuments=useQuery({queryKey:["closing-documents",closingPeriod?.id],queryFn:async()=>(await api.get<{items:Array<{id:number;entity_type:string;number:string;status:string;url:string}>}>(`/fiscal-periods/${closingPeriod!.id}/closing-documents`)).data,enabled:closingPeriod!==null});
  const closePeriod=useMutation({
    mutationFn:async(id:number)=>(await api.post(`/fiscal-periods/${id}/close`)).data,
    onSuccess:()=>{setClosingPeriod(null);toast.success("Accounting period closed");qc.invalidateQueries({queryKey:["fiscal-periods"]})},
    onError:(error:any)=>toast.error(error.response?.data?.detail||"Accounting period could not be closed"),
  });
  const reopenPeriod=useMutation({
    mutationFn:async({id,reason}:{id:number;reason:string})=>(await api.post(`/fiscal-periods/${id}/open`,{reason})).data,
    onSuccess:()=>{toast.success("Accounting period reopened");qc.invalidateQueries({queryKey:["fiscal-periods"]})},
    onError:(error:any)=>toast.error(error.response?.data?.detail||"Accounting period could not be reopened"),
  });

  const backdatePolicy=useMutation({
    mutationFn:async({id,allow}:{id:number;allow:boolean})=>(await api.patch(`/fiscal-periods/${id}/backdate-policy`,{allow_backdated_entries:allow})).data,
    onSuccess:()=>{toast.success("Backdate setting saved");qc.invalidateQueries({queryKey:["fiscal-periods"]})},
    onError:(error:any)=>toast.error(error.response?.data?.detail||"Backdate setting could not be saved"),
  });

  const reopen=(period:FiscalPeriod)=>{
    const reason=window.prompt(`Reason for reopening ${period.period_name}:`)?.trim();
    if(!reason)return;
    if(reason.length<3)return toast.error("Reopen reason must be at least 3 characters");
    reopenPeriod.mutate({id:period.id,reason});
  };

  return <DataWorkspace area="Finance"><div className="space-y-5">
    {closingPeriod && <Card className="space-y-3 p-3"><h2 className="font-semibold">Closing {closingPeriod.period_name}</h2>{closingDocuments.isLoading?<p>Loading purchasing documents…</p>:closingDocuments.isError?<p role="alert">Purchasing documents could not be checked.</p>:<><div className="max-h-64 overflow-auto">{closingDocuments.data?.items.length?<table className="table-standard w-full text-xs"><thead><tr><th>Unfinished document</th><th>Status</th></tr></thead><tbody>{closingDocuments.data.items.map(document=><tr key={`${document.entity_type}-${document.id}`}><td><Link className="text-blue-700 hover:underline" to={document.url}>{document.number}</Link></td><td>{document.status}</td></tr>)}</tbody></table>:<p>No unfinished purchasing documents in this period.</p>}</div><Button disabled={closePeriod.isPending} onClick={()=>closePeriod.mutate(closingPeriod.id)}>Close period and create closing journal</Button></>}<Button variant="outline" onClick={()=>setClosingPeriod(null)}>Cancel</Button></Card>}

    {!embedded && <FiscalWorkspaceHeader />}
    <PageHeader title="Accounting Periods" description="Initialize monthly accounting periods, close completed months, and reopen a closed period only with an auditable reason." actions={<div className="flex items-center gap-2"><input className={`${input} w-28`} type="number" min={2000} max={2100} value={year} onChange={event=>setYear(Number(event.target.value)||currentYear)}/><Button disabled={initialize.isPending} onClick={()=>initialize.mutate()}>{initialized?"Complete Missing Periods":"Initialize Accounting Year"}</Button>  <PrintPreviewButton src={`/finance-setup/accounting-periods/print?year=${year}`} title="Accounting Period Register" ariaLabel="Preview accounting periods" label="Print" />
</div>}/>

    {!initialized&&<Card className="border-amber-200 bg-amber-50 p-5"><div className="font-semibold text-amber-900">Accounting year {year} is not initialized</div><p className="mt-1 text-sm text-amber-800">Accounting documents dated in {year} cannot post to the General Ledger until a matching open accounting period exists. Initialize the year to create January through December automatically.</p></Card>}

    <div className="grid gap-3 sm:grid-cols-3">
      <Card className="p-4"><div className="text-xs uppercase text-slate-500">Accounting Year</div><div className="mt-1 text-xl font-semibold">{year}</div></Card>
      <Card className="p-4"><div className="text-xs uppercase text-slate-500">Configured Periods</div><div className="mt-1 text-xl font-semibold">{periods.data?.length??0} / 12</div></Card>
      <Card className="p-4"><div className="text-xs uppercase text-slate-500">Open Periods</div><div className="mt-1 text-xl font-semibold">{openCount}</div></Card>
    </div>

    <Card className="overflow-x-auto p-0">
      <table className="w-full min-w-[850px] text-sm">
        <thead><tr className="border-b text-left"><th className="p-3">Period</th><th>Start Date</th><th>End Date</th><th>Status</th><th>Allow backdated entries</th><th>Closing journal</th><th className="text-right">Action</th></tr></thead>
        <tbody>{periods.isLoading?<tr><td className="p-8 text-center text-slate-500" colSpan={7}>Loading accounting periods…</td></tr>:!periods.data?.length?<tr><td className="p-8 text-center text-slate-500" colSpan={7}>No accounting periods configured for {year}.</td></tr>:periods.data.map(period=>{const open=period.is_open&&!period.is_closed;return <tr key={period.id} className="border-b"><td className="p-3 font-medium">{period.period_name}</td><td>{period.start_date}</td><td>{period.end_date}</td><td><Badge variant={open?"success":"warning"}>{open?"OPEN":"CLOSED"}</Badge></td><td><input type="checkbox" aria-label={`Allow backdated entries in ${period.period_name}`} checked={period.allow_backdated_entries!==false} disabled={backdatePolicy.isPending} onChange={event=>backdatePolicy.mutate({id:period.id,allow:event.target.checked})}/></td><td>{period.closing_journal_ids?.map(id=><Link key={id} className="mr-2 text-blue-700 hover:underline" to={`/journal-entries/${id}`}>#{id}</Link>)}</td><td className="text-right">{open?<Button size="sm" variant="outline" disabled={closePeriod.isPending} onClick={()=>setClosingPeriod(period)}>Close Period</Button>:<Button size="sm" variant="outline" disabled={reopenPeriod.isPending} onClick={()=>reopen(period)}>Reopen</Button>}</td></tr>})}</tbody>
      </table>
    </Card>
    <p className="text-xs text-slate-500">Backdated entries are allowed only when the selected date’s period is open and its backdate setting is enabled. Administrators and Finance users may manage periods. Reopening requires a reason and is recorded in the audit trail. Closed periods are never bypassed automatically.</p>
  </div></DataWorkspace>;
}
