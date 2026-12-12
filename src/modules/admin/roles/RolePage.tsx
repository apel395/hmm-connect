import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {KeyRound, Pencil, Plus, Search, Trash2, Printer} from "lucide-react";
import { toast } from "sonner";
import ModuleSummary from "@/components/common/ModuleSummary";
import PageHeader from "@/components/common/PageHeader";
import Pagination from "@/components/datatable/Pagination";
import { FORM_UI } from "@/config/formUi";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Dialog, { DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import Empty from "@/components/ui/Empty";
import Input from "@/components/ui/Input";
import Label from "@/components/ui/Label";
import Loading from "@/components/ui/Loading";
import { Table, TBody, TD, TH, THead, TR, TableCellStack } from "@/components/ui/Table";
import DataWorkspace, { WorkspaceFilters } from "@/components/workspace/DataWorkspace";
import { apiErrorMessage } from "@/utils/apiError";
import { roleApi, type ManagedPermission, type ManagedRole } from "./roleApi";

const PAGE_SIZE = 20;
const CORE_ROLES = new Set([
  "SYSTEM_ADMINISTRATOR",
  "GENERAL_MANAGER",
  "GENERAL MANAGER",
  "PURCHASING",
  "HO PURCHASING",
  "HO_PURCHASING",
  "WAREHOUSE",
  "STORE",
  "CHEF",
  "PM/CAMP BOSS",
  "PM/CAMP_BOSS",
  "FINANCE",
  "AP",
  "DEPARTMENT",
  "AUDITOR",
  "VIEWER",
]);

function errorMessage(error: any, fallback: string) {
  const detail = error?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (detail?.message) return detail.message;
  return fallback;
}

export default function RolePage() {
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ["managed-roles"], queryFn: roleApi.list });
  const permissions = useQuery({ queryKey: ["managed-permissions"], queryFn: roleApi.permissions });
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"roles" | "matrix">("roles");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ManagedRole | null | "new">(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [permissionCodes, setPermissionCodes] = useState<string[]>([]);

  const editingRole = editing && editing !== "new" ? editing : null;
  const editingCoreRole = Boolean(editingRole && CORE_ROLES.has(editingRole.name));

  const save = useMutation({
    mutationFn: async () => {
      const payload = { name: name.trim(), description: description.trim() || null, permission_codes: [...new Set(permissionCodes)] };
      return editing === "new" ? roleApi.create(payload) : roleApi.update((editing as ManagedRole).id, payload);
    },
    onSuccess: async () => {
      toast.success("Role saved.");
      setEditing(null);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["managed-roles"] }),
        qc.invalidateQueries({ queryKey: ["managed-permissions"] }),
      ]);
    },
    onError: (error: any) => toast.error(errorMessage(error, "Role could not be saved.")),
  });
  const remove = useMutation({
    mutationFn: roleApi.remove,
    onSuccess: () => { toast.success("Role deleted."); qc.invalidateQueries({ queryKey: ["managed-roles"] }); },
    onError: (error: any) => toast.error(errorMessage(error, "Role could not be deleted.")),
  });

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (roles.data ?? []).filter((role) => [role.name, role.description, ...role.permissions.map((item) => item.code)].filter(Boolean).join(" ").toLowerCase().includes(term));
  }, [roles.data, search]);
  const pages = Math.max(Math.ceil(filtered.length / PAGE_SIZE), 1);
  const visibleRoles = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  useEffect(() => { setPage(1); }, [search]);
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  const matrix = useMemo(() => {
    const term = search.trim().toLowerCase();
    const roleList = [...(roles.data ?? [])].sort((left, right) => left.name.localeCompare(right.name));
    const visible = (permissions.data ?? []).filter((permission) =>
      !term || `${permission.code} ${permission.description ?? ""}`.toLowerCase().includes(term),
    );
    const modules = new Map<string, ManagedPermission[]>();
    for (const permission of visible) {
      const module = permission.code.split(".")[0];
      modules.set(module, [...(modules.get(module) ?? []), permission]);
    }
    return {
      roles: roleList,
      modules: [...modules.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([module, rows]) => [module, rows.sort((a, b) => a.code.localeCompare(b.code))] as const),
    };
  }, [roles.data, permissions.data, search]);

  function openRole(role?: ManagedRole) {
    if (role) {
      setEditing(role);
      setName(role.name);
      setDescription(role.description || "");
      setPermissionCodes([...new Set(role.permissions.map((item) => item.code))]);
    } else {
      setEditing("new");
      setName("");
      setDescription("");
      setPermissionCodes([]);
    }
  }

  function togglePermission(code: string, checked: boolean) {
    setPermissionCodes((current) => {
      const next = new Set(current);
      if (checked) next.add(code); else next.delete(code);
      return [...next];
    });
  }

  return (
    <DataWorkspace area="Admin">
      <PageHeader title="Roles" description="Manage core MMH-Connect roles and additional custom roles." actions={<>
        <Button onClick={() => openRole()}><Plus size={16}/> Create Role</Button>
        <Button variant="outline" onClick={() => window.print()}><Printer size={16}/> Print</Button>
      </>}/>
      <ModuleSummary metrics={[
        { label: "Roles", value: roles.data?.length ?? 0 },
        { label: "On this page", value: visibleRoles.length },
        { label: "Core roles", value: roles.data?.filter((role) => CORE_ROLES.has(role.name)).length ?? 0 },
        { label: "Custom roles", value: roles.data?.filter((role) => !CORE_ROLES.has(role.name)).length ?? 0 },
        { label: "Permissions", value: permissions.data?.length ?? 0 },
      ]}/>
      <WorkspaceFilters label="Filters" context={`Search: ${search.trim() || "All"} · ${filtered.length} of ${roles.data?.length ?? 0} roles`}>
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"/>
          <Input aria-label="Search roles or permissions" density={FORM_UI.defaultDensity} value={search} onChange={(event)=>setSearch(event.target.value)} className="pl-9" placeholder="Search roles or permissions..."/>
        </div>
      </WorkspaceFilters>
      {roles.isError && <div role="alert" className="mb-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">Roles could not be loaded. {apiErrorMessage(roles.error, "Retry the failed request.")}</div>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={view === "roles" ? "primary" : "outline"} onClick={() => setView("roles")}>Roles</Button>
        <Button size="sm" variant={view === "matrix" ? "primary" : "outline"} onClick={() => setView("matrix")}>Permission matrix</Button>
      </div>
      {view === "roles" ? <Card>
        {roles.isLoading ? <div className="py-12"><Loading message="Loading roles..."/></div>
          : roles.isError ? null
          : filtered.length === 0 ? <Empty icon={<KeyRound className="h-8 w-8"/>} title="No roles found." description="Adjust the search or create a new role."/>
          : <>
            <Table className="min-w-[760px]" containerClassName="border-0 shadow-none">
              <THead><TR className="whitespace-nowrap"><TH>Role</TH><TH numeric>Users</TH><TH>Permissions</TH><TH numeric>Actions</TH></TR></THead>
              <TBody>{visibleRoles.map((role)=><TR key={role.id}>
                <TD className="max-w-[280px]"><TableCellStack primary={role.name} secondary={role.description || undefined}/></TD>
                <TD numeric className="font-semibold">{role.user_count}</TD>
                <TD><div className="flex max-w-xl flex-wrap gap-1">{role.permissions.map((p)=><Badge key={p.code} variant="outline">{p.code}</Badge>)}</div></TD>
                <TD><div className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={()=>openRole(role)}><Pencil size={14}/> Edit</Button><Button size="sm" variant="danger" disabled={CORE_ROLES.has(role.name) || role.user_count>0} onClick={()=>{if(window.confirm(`Delete role ${role.name}?`)) remove.mutate(role.id)}}><Trash2 size={14}/> Delete</Button></div></TD>
              </TR>)}</TBody>
            </Table>
            <Pagination page={page} pages={pages} total={filtered.length} pageSize={PAGE_SIZE} noun="roles" onChange={setPage}/>
          </>}
      </Card>
        : (
        <Card className="overflow-hidden">
          {permissions.isLoading || roles.isLoading ? <div className="py-12"><Loading message="Loading permission matrix..."/></div>
            : permissions.isError || roles.isError ? <div role="alert" className="m-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">The permission matrix could not be loaded. {apiErrorMessage(permissions.error ?? roles.error, "Retry the failed request.")}</div>
            : matrix.modules.length === 0 ? <Empty icon={<KeyRound className="h-8 w-8"/>} title="No permissions match." description="Adjust the search to see the matrix."/>
            : <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-sm">
                  <THead>
                    <TR className="whitespace-nowrap">
                      <TH className="sticky left-0 z-10 bg-white">Permission</TH>
                      {matrix.roles.map((role) => (
                        <TH key={role.id} numeric title={role.name}>
                          <span className="block max-w-[72px] truncate text-[11px]">{role.name}</span>
                        </TH>
                      ))}
                    </TR>
                  </THead>
                  <TBody>
                    {matrix.modules.map(([module, rows]) => (
                      <Fragment key={module}>
                        <TR>
                          <TD colSpan={matrix.roles.length + 1} className="bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600">{module}</TD>
                        </TR>
                        {rows.map((permission) => {
                          const holders = matrix.roles.filter((role) => role.permissions.some((item) => item.code === permission.code));
                          return (
                            <TR key={permission.code} className="border-t">
                              <TD className="sticky left-0 z-10 min-w-[260px] bg-white">
                                <div className="font-mono text-xs text-slate-800">{permission.code}</div>
                                {permission.description && <div className="text-[11px] text-slate-500">{permission.description}</div>}
                                {holders.length === 0 && <Badge variant="warning">No role</Badge>}
                              </TD>
                              {matrix.roles.map((role) => (
                                <TD key={role.id} numeric>
                                  {role.permissions.some((item) => item.code === permission.code)
                                    ? <span className="font-semibold text-emerald-700" title={`${role.name} has ${permission.code}`}>✓</span>
                                    : <span className="text-slate-300" aria-label={`${role.name} does not have ${permission.code}`}>·</span>}
                                </TD>
                              ))}
                            </TR>
                          );
                        })}
                      </Fragment>
                    ))}
                  </TBody>
                </table>
              </div>
              <p className="border-t p-3 text-xs text-slate-500">
                System administrators bypass permission checks. An amber “No role” badge means the permission is defined but not granted to any role.
              </p>
            </>}
        </Card>
        )}
      <Dialog open={editing!==null} onOpenChange={(open)=>!open&&setEditing(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>{editing==="new"?"Create Role":"Edit Role"}</DialogTitle></DialogHeader>
          <DialogBody className="space-y-5">
            <div><Label required>Role Name</Label><Input disabled={editingCoreRole} value={name} onChange={(e)=>setName(e.target.value)} placeholder="e.g. PURCHASING"/>{editingCoreRole&&<p className="mt-1 text-xs text-slate-500">Core role names are fixed because application authorization refers to these canonical names.</p>}</div>
            <div><Label>Description</Label><Input value={description} onChange={(e)=>setDescription(e.target.value)}/></div>
            <div><Label>Permissions</Label>
              {permissions.isLoading ? <div className="mt-4"><Loading/></div>
                : permissions.isError ? <div role="alert" className="mt-2 text-sm text-red-700">Permissions could not be loaded. {apiErrorMessage(permissions.error, "Retry the failed request.")}</div>
                : <div className="mt-2 grid gap-2 sm:grid-cols-2">{(permissions.data ?? []).map((permission)=><label key={permission.code} className="flex items-start gap-2 rounded border p-3 text-sm"><input type="checkbox" className="mt-1" checked={permissionCodes.includes(permission.code)} onChange={(event)=>togglePermission(permission.code,event.target.checked)}/><span><span className="font-medium">{permission.code}</span>{permission.description&&<span className="block text-xs text-slate-500">{permission.description}</span>}</span></label>)}</div>}
            </div>
          </DialogBody>
          <DialogFooter><Button variant="outline" onClick={()=>setEditing(null)}>Cancel</Button><Button loading={save.isPending} disabled={!name.trim() || permissions.isLoading} onClick={()=>save.mutate()}>Save Role</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </DataWorkspace>
  );
}
