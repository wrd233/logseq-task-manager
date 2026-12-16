import {pageWorkRef} from './catalog-pages.ts';
import { resolveDshTarget } from "./dsh-work.ts";
import { WorkspaceError, sameWorkRef, sameWorkScope, parseWorkspaceDescriptor, parseWorkspaceCall, parseWorkBinding, type AgentWorkBinding, type WorkspacePluginDescriptor, type WorkspaceDelivery, type WorkRef } from "@task-copilot/contracts";
import { desktopBridge, desktopFiles } from "../../host/desktop-files.ts";
import type { ContentInstallation } from "../content-writeback/installer.ts";
import type { ScopeLease } from "../content-writeback/protocol.ts";
import type { Materials } from "../materials/controller.ts";
import type { MaterialResult } from "../materials/service.ts";
import type { WorkView } from "../work-view/controller.ts";
import { graphIdentity } from "../../graph-adapter.ts";
import { stageGraphMetadata } from "./stage-graph.ts";
import { AgentWorkspaceRouter, type WorkspaceBindingPort, type OptionalStagePort, type WorkspaceSourcePort } from "./router.ts";
import type { WorkspaceContextService } from "../../workspace/context-service.ts";
import { GuidanceService } from "./guidance.ts";
import { CollaborationService } from "./collaboration.ts";
import { CollaborationUI } from "./collaboration-ui.ts";
import { OrdinaryTodoService } from "../ordinary-todo/service.ts";
import { OrdinaryTodoUI } from "../ordinary-todo/ui.ts";
import { WritingFormatService } from "../writing-format/service.ts";
import { WritingFormatUI } from "../writing-format/ui.ts";
import { pageWorkIds } from "../../workspace/page-identity.ts";
import type { NoteTidyInput, NoteTidyPlan, StagedWritebackProposalView } from "../note-tidy/types.ts";
import type { StageSnapshot, StageUserAction } from "@task-copilot/stage-runtime";
import type { CollaborateHandoffResult, CollaborateTargetId, CollaborateTargetsView, ReadingModelInput, ReadingHandoff, ReadingJobStartRequest, ReadingJobSnapshot, ReadingPrivacyMode, ReadingProvidersView } from "../work-view/reading-ai.ts";
export function workspaceBindingPort(service: WorkspaceContextService): WorkspaceBindingPort {
    const witnesses=new WeakMap<AgentWorkBinding,()=>boolean>();
    const read = async (rootUuid: string,pageScope?:ScopeLease["scope"]): Promise<AgentWorkBinding> => {
        const graph = await logseq.App.getCurrentGraph(), scope = pageScope??{ graphId: graphIdentity(graph), rootUuid };
        if(scope.graphId!==graphIdentity(graph)||scope.rootUuid!==rootUuid)throw new WorkspaceError("SCOPE_MISMATCH");
        const binding = await service.resolve(scope);
        if (!binding)
            throw new WorkspaceError("WORKSPACE_BINDING_REQUIRED", "请先关联这份工作的目录，并选择它的工作入口块。");
        return { scope, directory: binding.directory, organization: binding.manifest.organization, workspaceId: binding.manifest.workspaceId, provider: "workspace" };
    };
    return { selected: async (root,page) => { const value = await read(root,page); witnesses.set(value,service.observeScope(value.scope)); return value; }, valid: async (binding) => {
        const witness=witnesses.get(binding);return !!witness&&witness()&&JSON.stringify(await read(binding.scope.rootUuid,binding.scope.kind==="page"?binding.scope:undefined))===JSON.stringify(binding)&&witness();
    }, materialIds: async (binding) => {
            const resolved = await service.resolve(binding.scope);
            if (!resolved || resolved.manifest.workspaceId !== binding.workspaceId || resolved.directory !== binding.directory)
                throw new WorkspaceError("CONNECTION_REVOKED");
            return resolved.manifest.associations.flatMap(item => item.kind === "material" ? [item.id] : []);
        } };
}
export function installAgentWorkspace(options: {
    content: ContentInstallation;
    materials: Materials | null;
    work: WorkView | null;
    binding: WorkspaceBindingPort;
    source?: WorkspaceSourcePort;
    stage?: OptionalStagePort;
    ensureDshWork?: (scope: ScopeLease["scope"], check: () => Promise<void>) => Promise<unknown>;
    formalTarget?: (uuid: string) => Promise<{objectId: string; title: string} | null>;
    intervalMs?: number;
}) {
    let disposed = false, generation = 0, graphGeneration = 0, timer: ReturnType<typeof setTimeout> | null = null, busy = false, failures = 0;
    let connection: {
        descriptor: WorkspacePluginDescriptor;
        id: string;
        binding: AgentWorkBinding;
        lease: ScopeLease;
        epoch: number;
        fileWrite: boolean;
        descriptorPath:string;
        workRef: WorkRef | undefined;
    } | null = null;
    let recovery: { binding: AgentWorkBinding; workRef: WorkRef; previousId: string } | null = null;
    const binding = options.binding;
    const todo=new OrdinaryTodoService({...options.content.trustedTodo,valid:options.content.valid});
    const formatting=new WritingFormatService({...options.content.trustedFormatting,valid:options.content.valid});
    const guidance=new GuidanceService(logseq.FileStorage);
    const permissions=()=>({read:connection!==null,bodyWrite:connection!==null&&options.content.api.capabilities().bodyAuthorized,structureWrite:connection!==null&&options.content.api.capabilities().structureAuthorized,fileWrite:connection?.fileWrite??false,ordinaryTodo:connection!==null&&todo.status(connection.lease).authorized,formalApproval:false as const});
    const collaboration=options.source?new CollaborationService({storage:logseq.FileStorage,guidance,refresh:scope=>options.source!.refresh(scope),materials:async selected=>router!.sceneMaterials(selected),reading:()=>options.work?.readingAPI.read()??null,permissions,editing:async()=>!!await logseq.Editor.checkEditing()}):undefined;
    const router:AgentWorkspaceRouter|null = options.materials && binding ? new AgentWorkspaceRouter({ content: options.content, materials: options.materials, work: options.work, binding, guidance,todo,formatting,...(collaboration?{collaboration}:{}),allowsFileWrite:lease=>connection?.lease===lease&&connection.fileWrite, ...(options.source ? { source: options.source } : {}), ...(options.stage ? { stage: options.stage } : {}) }) : null;
    const report = (error: unknown) => {
        if (!disposed)
            void logseq.UI.showMsg(error instanceof Error ? error.message : String(error), "warning");
    };
    const post = async (descriptor: WorkspacePluginDescriptor, path: string, input: unknown, timeout=30000,signal?:AbortSignal) => {
        let response: Response;
        try {
            response = await fetch(`${descriptor.baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-workspace-plugin": descriptor.pluginToken, "x-workspace-instance": descriptor.instanceId }, body: JSON.stringify(input), signal: signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout) });
        } catch (error) {
            if (signal?.aborted) throw error;
            throw new WorkspaceError("CHANNEL_UNAVAILABLE", `无法连接本机 Companion 服务（${descriptor.baseUrl}），请确认 Companion 已启动。`);
        }
        const result = await response.json() as {
            error?: {
                code: string;
                message: string;
            };
            delivery?: WorkspaceDelivery;
            instanceId?: string;
            value?: unknown;
        };
        if (!response.ok)
            throw new WorkspaceError(result.error?.code ?? "CHANNEL_FAILED", result.error?.message);
        return result;
    };
    const revoke = (closeUI=true, preserveFormatUI=false, keepRecovery=false) => {
        if (!keepRecovery) recovery = null;
        const previous = connection;
        connection = null;
        generation++;
        router?.clear();
        todo.revoke();if(!preserveFormatUI)todoUI?.close();
        formatting.clear();if(!preserveFormatUI)formatUI?.close();
        if(closeUI&&!preserveFormatUI)ui?.close();
        if(previous&&options.content.valid(previous.lease))options.content.api.revoke();
        if (timer)
            clearTimeout(timer);
        timer = null;
        if (previous)
            void post(previous.descriptor, "/plugin/revoke", { connectionId: previous.id }).catch(() => undefined);
    };
    const valid = async (value: NonNullable<typeof connection>) => {
        if (disposed || connection !== value || generation !== value.epoch || !router)
            throw new WorkspaceError("CONNECTION_REVOKED");
        await router.assert(value.binding, value.lease);
        if (disposed || connection !== value)
            throw new WorkspaceError("CONNECTION_REVOKED");
    };
    const processDelivery = async (value: NonNullable<typeof connection>, delivery: WorkspaceDelivery) => {
        busy = true;
        let returned = false;
        try {
            await valid(value);
            const parsed = parseWorkspaceCall({ schemaVersion: delivery.schemaVersion, instanceId: delivery.instanceId, connectionId: delivery.connectionId, clientId: delivery.clientId, requestId: delivery.requestId, command: delivery.command, payload: delivery.payload, ...(delivery.readTarget ? {readTarget: delivery.readTarget} : {}) });
            if (parsed.instanceId !== value.descriptor.instanceId || parsed.connectionId !== value.id || JSON.stringify(parseWorkBinding(delivery.binding)) !== JSON.stringify(parseWorkBinding(value.binding)))
                throw new WorkspaceError("CONNECTION_STALE");
            if (parsed.readTarget && !sameWorkScope(parsed.readTarget.scope, value.binding.scope)) throw new WorkspaceError("SCOPE_MISMATCH");
            // Resolve identity from the live host, never from discovery/cache metadata.
            let workRef;
            if (parsed.clientId.startsWith("dsh:")) {
                const resolved = await resolveDshTarget(value.binding.scope, {getBlock: id => logseq.Editor.getBlock(id), formal: options.formalTarget ?? (async () => null), check: () => valid(value)});
                workRef = resolved.scope.kind === "page" ? await pageWorkRef(resolved.scope.graphId, resolved.scope.rootUuid, () => {
                    if (disposed || connection !== value || !options.content.valid(value.lease)) throw new WorkspaceError("CONNECTION_REVOKED");
                }) : resolved.workRef;
                if (!sameWorkScope(resolved.scope, value.binding.scope) || parsed.readTarget && !sameWorkRef(parsed.readTarget.workRef, workRef)) throw new WorkspaceError("WORK_REF_MISMATCH");
            }
            const handled = await router!.handle({ ...parsed, scope: value.binding.scope, binding: value.binding }, value.lease);
            const result = parsed.command === "status" ? {...handled as Record<string, unknown>, ...(workRef ? {workRef} : {})} : handled;
            returned = true;
            await valid(value);
            await post(value.descriptor, "/plugin/complete", { connectionId: value.id, clientId: parsed.clientId, requestId: parsed.requestId, value: result });
            await valid(value);
            router!.delivered({...parsed,scope:value.binding.scope,binding:value.binding},result);
        }
        catch (error) {
            const uncertain = returned && ["content.apply", "content.retry", "content.recover", "todo.apply", "todo.retry", "todo.resumeIdentity", "stage.submit", "materials.capture", "materials.associate", "materials.save"].includes(delivery.command);
            const code = uncertain ? "TRANSPORT_OUTCOME_UNKNOWN" : error instanceof WorkspaceError ? error.code : error instanceof Error ? error.message.split(":")[0]! : "CAPABILITY_FAILED";
            await post(value.descriptor, "/plugin/complete", { connectionId: value.id, clientId: delivery.clientId, requestId: delivery.requestId, error: { code: code.slice(0, 128), message: uncertain ? "Local operation returned, but delivery/lifetime confirmation failed; query the original Journal request or material version before retrying." : error instanceof Error ? error.message.slice(0, 500) : code } }).catch(() => undefined);
        }
        finally {
            busy = false;
        }
    };
    const tick = async (value: NonNullable<typeof connection>) => {
        let verified = false;
        try {
            await valid(value);
            verified = true;
            // Poll keeps the lease online while an SDK operation is in flight. Busy polls
            // intentionally do not pick up another delivery.
            const result = await post(value.descriptor, "/plugin/poll", { connectionId: value.id, busy });
            failures = 0;
            if (result.delivery && !busy)
                void processDelivery(value, result.delivery);
        }
        catch (error) {
            if (disposed || connection !== value)
                return;
            if (error instanceof WorkspaceError && ["CONNECTION_REVOKED", "CONNECTION_STALE", "DESCRIPTOR_STALE", "WORKSPACE_OFFLINE"].includes(error.code) || ++failures >= 3) {
                revoke();
                // A transport loss after local authority was checked may reuse
                // that exact read scope. A local revocation ends the grant.
                if (verified && value.workRef) scheduleRecovery(recovery = {binding: value.binding, workRef: value.workRef, previousId: value.id});
                return;
            }
        }
        if (connection === value && !disposed)
            timer = setTimeout(() => void tick(value), options.intervalMs ?? 250);
    };
    const targetFor=async(explicitTarget?:string|ScopeLease["scope"])=>{
        const epoch=generation;
        const scope=(options.work?.snapshot() as {readingScope?:ScopeLease["scope"]}|undefined)?.readingScope;
        const target=explicitTarget??(scope?.kind==="page"?scope:(await logseq.Editor.getCurrentBlock())?.uuid);
        if(disposed||epoch!==generation)throw new WorkspaceError("CONNECTION_REVOKED");return target;
    };
    const readDescriptor=async(graphId:string)=>{
        let path=String(logseq.settings?.agentWorkspaceDescriptor??"").trim();
        if(!path){const dot=await desktopBridge().doAction(["getLogseqDotDirRoot"]);if(typeof dot==="string"&&dot.endsWith("/.logseq"))path=`${dot.slice(0,-8)}/.task-copilot-workspace/workspace-plugin.json`;}
        if(!path.startsWith("/"))throw new WorkspaceError("PLUGIN_DESCRIPTOR_REQUIRED","请先启动工作台服务（Companion）。");
        let descriptorText:string;try{descriptorText=await desktopFiles(()=>graphId).read(path);}catch{throw new WorkspaceError("PLUGIN_DESCRIPTOR_REQUIRED","请先启动工作台服务（Companion）。");}
        return {path,descriptor:parseWorkspaceDescriptor(JSON.parse(descriptorText),true) as WorkspacePluginDescriptor};
    };
    const currentDescriptor=async()=>{
        const graphId=graphIdentity(await logseq.App.getCurrentGraph());
        return (await readDescriptor(graphId)).descriptor;
    };
    const generateReading=async(input:ReadingModelInput,signal?:AbortSignal)=>{
        const epoch=graphGeneration,scope=input.source.scope;
        const check=async()=>{const work=options.work?.readingAPI.read().scope;if(disposed||graphGeneration!==epoch||graphIdentity(await logseq.App.getCurrentGraph())!==scope.graphId||!work||!sameWorkScope(work,scope))throw new WorkspaceError("SCOPE_MISMATCH");};
        await check();const {descriptor}=await readDescriptor(scope.graphId);await check();
        const response=await post(descriptor,"/plugin/reading-model",input,190000,signal);await check();return response.value;
    };
    const readingProviders=async():Promise<ReadingProvidersView>=>{
        const descriptor=await currentDescriptor();
        const response=await post(descriptor,"/plugin/reading-providers",{},10000);
        return response.value as ReadingProvidersView;
    };
    const selectReadingRoute=async(route:{defaultProfileId?:string|null;fast?:string|null;deep?:string|null;local?:string|null}):Promise<ReadingProvidersView>=>{
        const descriptor=await currentDescriptor();
        const response=await post(descriptor,"/plugin/reading-providers/route",route,10000);
        return response.value as ReadingProvidersView;
    };
    const startReadingJob=async(input:ReadingJobStartRequest):Promise<{job:ReadingJobSnapshot;deduplicated:boolean}>=>{
        const {descriptor}=await readDescriptor(input.input.source.scope.graphId);
        const response=await post(descriptor,"/plugin/reading-jobs/start",input,30000);
        return response.value as {job:ReadingJobSnapshot;deduplicated:boolean};
    };
    const readingJobStatus=async(query:{jobId?:string;workKey?:string}):Promise<{job:ReadingJobSnapshot|null}>=>{
        const descriptor=await currentDescriptor();
        const response=await post(descriptor,"/plugin/reading-jobs/status",query,10000);
        return response.value as {job:ReadingJobSnapshot|null};
    };
    const ackReadingJob=async(jobId:string):Promise<void>=>{
        const descriptor=await currentDescriptor();
        await post(descriptor,"/plugin/reading-jobs/ack",{jobId},10000);
    };
    const cancelReadingJob=async(query:{jobId?:string;workKey?:string}):Promise<void>=>{
        const descriptor=await currentDescriptor();
        await post(descriptor,"/plugin/reading-jobs/cancel",query,10000);
    };
    const workKeyFor=(scope:ScopeLease["scope"])=>{
        try { return JSON.stringify([scope.graphId, pageWorkIds(scope, localStorage)[0], scope.kind ?? "block"]); }
        catch { return JSON.stringify([scope.graphId, scope.rootUuid, scope.kind ?? "block"]); }
    };
    const localPrivacyFor=(workKey:string):ReadingPrivacyMode=>{
        try { return localStorage.getItem(`workbench:reading-local:${workKey}`) === "true" ? "local-only" : "default"; }
        catch { return "default"; }
    };
    const collaborateTargets=async():Promise<CollaborateTargetsView>=>{
        const descriptor=await currentDescriptor();
        const response=await post(descriptor,"/plugin/collaborate/targets",{},10000);
        return response.value as CollaborateTargetsView;
    };
    const selectCollaborateTarget=async(defaultTarget:CollaborateTargetId):Promise<CollaborateTargetsView>=>{
        const descriptor=await currentDescriptor();
        const response=await post(descriptor,"/plugin/collaborate/targets",{defaultTarget},10000);
        return response.value as CollaborateTargetsView;
    };
    const setWorkPrivacy=async(workKey:string,privacyMode:ReadingPrivacyMode,scope?:ScopeLease["scope"]):Promise<void>=>{
        const descriptor=await currentDescriptor();
        await post(descriptor,"/plugin/work-privacy",{workKey,privacyMode,...(scope?{scope}:{})},10000);
    };
    const runNoteTidy=async(input:{privacyMode:ReadingPrivacyMode;input:NoteTidyInput},signal?:AbortSignal):Promise<NoteTidyPlan>=>{
        const epoch=graphGeneration,scope=input.input.scope;
        const check=async()=>{const work=options.work?.readingAPI.read().scope;if(disposed||graphGeneration!==epoch||graphIdentity(await logseq.App.getCurrentGraph())!==scope.graphId||!work||!sameWorkScope(work,scope))throw new WorkspaceError("SCOPE_MISMATCH");};
        await check();const {descriptor}=await readDescriptor(scope.graphId);await check();
        const response=await post(descriptor,"/plugin/note-tidy",input,190000,signal);await check();
        return response.value as NoteTidyPlan;
    };
    const listWritebackProposals=async(workKey:string):Promise<StagedWritebackProposalView[]>=>{
        const descriptor=await currentDescriptor();
        const response=await post(descriptor,"/plugin/writeback-proposals",{action:"list",workKey},10000);
        return ((response.value as {proposals?:StagedWritebackProposalView[]})?.proposals)??[];
    };
    const consumeWritebackProposal=async(proposalId:string,action:"consume"|"dismiss"="consume"):Promise<void>=>{
        const descriptor=await currentDescriptor();
        await post(descriptor,"/plugin/writeback-proposals",{action,proposalId},10000);
    };
    // Do not deliver a response from the previous graph to either the stage or the focus capsule.
    const stageRequest = async <T,>(path: string, input: unknown): Promise<T> => {
        const epoch = graphGeneration;
        const check = () => {
            if (disposed || graphGeneration !== epoch) throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "图谱已切换，请回到原图谱核对。");
        };
        const descriptor = await currentDescriptor();
        check();
        const response = await post(descriptor, path, input, 10000);
        check();
        return response.value as T;
    };
    const stageState = () => stageRequest<StageSnapshot>("/plugin/stage/state", {});
    const stageAction = (action: StageUserAction) =>
        stageRequest<{ snapshot: StageSnapshot; archivedInboxIds: string[]; warning?: string }>("/plugin/stage/action", { action });
    const stageAnchor = (workKey: string) => stageRequest<StageSnapshot>("/plugin/stage/anchor", { workKey, source: "logseq" });
    const stageOpenDsh=async():Promise<{url:string;gaze?:string;stageWorkspaceDir:string}>=>{
        const epoch=graphGeneration;
        const check=()=>{if(disposed||graphGeneration!==epoch)throw new WorkspaceError("GRAPH_SCOPE_CHANGED");};
        const graph=await logseq.App.getCurrentGraph();check();
        const metadata=await stageGraphMetadata(graph,logseq.App);check();
        const {descriptor}=await readDescriptor(metadata.graphId??"");check();
        const response=await post(descriptor,"/plugin/stage/open-dsh",metadata,10000);check();
        return response.value as {url:string;gaze?:string;stageWorkspaceDir:string};
    };
    const allow = async (explicitTarget?: string|ScopeLease["scope"], organize=false, readOnly=false, preserveUI=false, resume?: NonNullable<typeof recovery>) => {
        if (!router || !binding)
            throw new WorkspaceError("MATERIALS_UNAVAILABLE");
        const targetValue=await targetFor(explicitTarget);
        if(typeof targetValue!=="string"&&targetValue?.kind==="page"&&(!readOnly||organize))throw new WorkspaceError("BLOCK_SCOPE_REQUIRED","页面连接提供读取与读法；写作需另选真实块范围。");
        if (resume && recovery !== resume) throw new WorkspaceError("CONNECTION_REVOKED");
        revoke(!preserveUI, false, !!resume);
        const epoch = generation;
        const target=typeof targetValue==="string"?targetValue:targetValue?.rootUuid;
        if (!target)
            throw new WorkspaceError("SOURCE_REQUIRED");
        const selected = await binding.selected(target,typeof targetValue!=="string"?targetValue:undefined);
        if (resume && JSON.stringify(parseWorkBinding(selected)) !== JSON.stringify(parseWorkBinding(resume.binding)))
            throw new WorkspaceError("WORK_SCOPE_CHANGED");
        const {path,descriptor}=await readDescriptor(selected.scope.graphId);
        if (disposed || epoch !== generation)
            throw new WorkspaceError("CONNECTION_REVOKED");
        if(selected.scope.kind==="page")await options.content.establishPageRead(selected.scope);
        else if(readOnly)await options.content.establishRead(target);
        else await options.content.establish(target,organize);
        const lease = options.content.capture(selected.scope);
        if (!lease)
            throw new WorkspaceError("SCOPE_MISMATCH");
        if (!readOnly) options.content.restrict(lease,()=>{
            const scope=(options.work?.snapshot() as {readingScope?:AgentWorkBinding["scope"]&{kind?:string}}|undefined)?.readingScope;
            return !scope||sameWorkScope(scope,selected.scope);
        });
        if(disposed||epoch!==generation){if(options.content.valid(lease))options.content.api.revoke();throw new WorkspaceError("CONNECTION_REVOKED");}
        const value = { descriptor, descriptorPath:path, id: crypto.randomUUID(), binding: selected, lease, epoch, fileWrite:false, workRef: undefined as WorkRef | undefined };
        try{
            const check = () => {
                if (disposed || epoch !== generation || !options.content.valid(lease)) throw new WorkspaceError("CONNECTION_REVOKED");
            };
            await router.assert(selected, lease);
            try {
                const {scope} = selected;
                const formal = scope.kind === "page" ? null : await options.formalTarget?.(scope.rootUuid);
                value.workRef = scope.kind === "page" ? await pageWorkRef(scope.graphId, scope.rootUuid, check) :
                    formal ? {kind: "kernel", objectId: formal.objectId} :
                    {kind: "logseq", graphId: scope.graphId, rootUuid: scope.rootUuid, sourceKind: "block"};
            } catch (error) {
                if (resume) throw error;
            }
            check();
            if (resume && !sameWorkRef(resume.workRef, value.workRef)) throw new WorkspaceError("WORK_REF_MISMATCH");
            const connectWorkKey = workKeyFor(selected.scope);
            const connectPrivacy = localPrivacyFor(connectWorkKey);
            await post(descriptor, "/plugin/connect", { connectionId: value.id, binding: selected, workKey: connectWorkKey, privacyMode: connectPrivacy, ...(value.workRef ? {workRef: value.workRef} : {}), ...(resume ? {recoverFrom: resume.previousId} : {}) });
            if (disposed || epoch !== generation || !options.content.valid(lease)) throw new WorkspaceError("CONNECTION_REVOKED");
        }catch(error){
            void post(descriptor, "/plugin/revoke", { connectionId: value.id }).catch(() => undefined);
            if(options.content.valid(lease))options.content.api.revoke();throw error;
        }
        connection = value;
        recovery = null;
        failures = 0;
        void tick(value);
        if (resume) return;
        await logseq.UI.showMsg(readOnly?"已连接这份工作，可读取和设计读法。正文、文件写作及 TODO 需分别授权。":organize?"已连接，允许润色正文及同一对象内整理原块位置；TODO 文本及材料权限保持。":"已连接这份工作，允许维护此处正文。材料权限与 TODO 保护继续有效。", "success");
    };
    const scheduleRecovery = (resume: NonNullable<typeof recovery>) => {
        timer = setTimeout(async () => {
            if (disposed || recovery !== resume) return;
            try { await allow(resume.binding.scope, false, true, true, resume); }
            catch (error) {
                if (disposed || recovery !== resume) return;
                if (error instanceof WorkspaceError && ["WORK_SCOPE_CHANGED", "WORK_REF_MISMATCH", "SCOPE_MISMATCH", "WORKSPACE_BINDING_REQUIRED", "CONNECTION_REVOKED", "RECOVERY_SUPERSEDED"].includes(error.code)) {
                    recovery = null;
                    return;
                }
                scheduleRecovery(resume);
            }
        }, 2500);
    };
    const localCall = async (command: "files.list" | "files.read" | "files.associate" | "collaboration.refresh", payload: Record<string, unknown>): Promise<unknown> => {
        const value = connection;
        if (!value)
            throw new WorkspaceError("CHANNEL_UNAVAILABLE");
        await valid(value);
        const response = await post(value.descriptor, "/plugin/call", { schemaVersion: 1, instanceId: value.descriptor.instanceId, connectionId: value.id, clientId: "local-files-ui", requestId: crypto.randomUUID(), command, payload });
        await valid(value);
        const result = response.value;
        return result && typeof result === "object" && "provenance" in result && "value" in result ? result.value : result;
    };
    const ui=new CollaborationUI({guidance,report,stateDirectory:()=>connection?.descriptorPath.slice(0,connection.descriptorPath.lastIndexOf("/"))??null,context:async explicitTarget=>{
        const targetValue=await targetFor(explicitTarget),target=typeof targetValue==="string"?targetValue:targetValue?.rootUuid;
        if(!target||!options.source)throw new WorkspaceError("SOURCE_REQUIRED");
        const selected=await binding.selected(target,typeof targetValue!=="string"?targetValue:undefined);
        const check=async()=>{if(disposed||!await binding.valid(selected))throw new WorkspaceError("CONNECTION_REVOKED");};
        const workspace=await options.source.refresh(selected.scope);await check();
        if(workspace.freshness!=="checked"||!workspace.observed)throw new WorkspaceError("SOURCE_UNAVAILABLE");
        const sources=[...workspace.observed.primary.blocks,...workspace.observed.sources.flatMap(s=>s.snapshot?.blocks??[])];
        const backgroundSources=[...new Map(sources.map(b=>[b.sourceId,b])).values()];
        return {binding:selected,source:workspace.observed.primary,backgroundSources,guidance:await guidance.read(selected,check),check};
    },prepare:async(root,request,backgroundSourceIds)=>{
        // Preserve an existing explicit grant for this same work. A fresh entry
        // establishes only read/presentation authority.
        if(!connection||(typeof root==="string"?connection.binding.scope.rootUuid!==root||connection.binding.scope.kind!==undefined:!sameWorkScope(connection.binding.scope,root)))await allow(root,false,true,true);
        const value=connection;if(!value||!collaboration)throw new WorkspaceError("CHANNEL_UNAVAILABLE");
        const check=()=>valid(value);await check();
        await collaboration.prepare(value.binding,{request,backgroundSourceIds},check);
        return localCall("collaboration.refresh",{});
    }});
    const allowFiles=async()=>{
        const value=connection;if(!value)throw new WorkspaceError("CHANNEL_UNAVAILABLE","先连接这份工作，再明确允许它的文件写作。");
        await valid(value);value.fileWrite=true;await logseq.UI.showMsg("已允许 Agent 在这份工作的目录中写材料；正文和普通 TODO 许可独立保持。","success");
    };
    const todoUI=new OrdinaryTodoUI({service:todo,valid:options.content.valid,context:async()=>{
        const value=connection;if(!value)throw new WorkspaceError("CHANNEL_UNAVAILABLE","先连接这份工作，再选择普通 TODO 的范围和操作。");
        await valid(value);if(value.lease.scope.kind==="page")throw new WorkspaceError("BLOCK_SCOPE_REQUIRED");const read=await options.content.trustedTodo.read(value.lease.scope);await valid(value);return {lease:value.lease,read};
    }});
    const formatUI=new WritingFormatUI({service:formatting,valid:options.content.valid,context:async root=>{
        const workScope=(options.work?.snapshot() as {readingScope?:AgentWorkBinding["scope"]&{kind?:string}}|undefined)?.readingScope;
        if(workScope?.kind==="page")throw new WorkspaceError("BLOCK_SCOPE_REQUIRED","页面的行首整理需要选定真实块范围。");
        const target=root??connection?.binding.scope.rootUuid??workScope?.rootUuid??(await logseq.Editor.getCurrentBlock())?.uuid;
        if(!target)throw new WorkspaceError("SOURCE_REQUIRED");
        let lease:ScopeLease;
        if(connection&&connection.binding.scope.rootUuid===target){await valid(connection);lease=connection.lease;}
        else {
            revoke(true,true);await options.content.establishRead(target,true);const current=options.content.local.lifetime();if(!current)throw new WorkspaceError("SCOPE_REVOKED");lease=current;
            options.content.restrict(lease,()=>{const scope=(options.work?.snapshot() as {readingScope?:AgentWorkBinding["scope"]&{kind?:string}}|undefined)?.readingScope;return !scope||scope.kind!=="page"&&sameWorkScope(scope,lease.scope);});
        }
        const read=await options.content.trustedFormatting.read(lease.scope);if(disposed||!options.content.valid(lease))throw new WorkspaceError("SCOPE_REVOKED");return {lease,read};
    }});
    options.materials?.setDirectoryObserver({
        stop: revoke,
        available: context => !!connection && context.directory === connection.binding.directory && context.sourceUuid === connection.binding.scope.rootUuid,
        list: async () => {
            const value = await localCall("files.list", {}) as {
                observation: {
                    files: Array<{
                        path: string;
                        kind: string;
                        availability: string;
                        materialId: string | null;
                    }>;
                    truncated: unknown[];
                };
            };
            return { files: value.observation.files, truncated: value.observation.truncated.length > 0 };
        },
        read: async (path) => await localCall("files.read", { path }) as {
            content?: string | null;
            reason?: string;
            read?: string;
        },
        associate: async (path) => await localCall("files.associate", { path }) as MaterialResult,
    });
    const menu = logseq.App.registerCommand("block-context-menu-item", { key: "agent-workspace-allow-block", label: "工作台：允许 Agent 维护此块范围正文" }, ({ uuid }: {
        uuid: string;
    }) => {
        if (!disposed)
            return allow(uuid).catch(report);
    });
    const readMenu=logseq.App.registerCommand("block-context-menu-item",{key:"agent-workspace-read-block",label:"工作台：只读连接此工作"},(event:{uuid?:string;args?:Array<{uuid?:string}>})=>{
        if(!disposed)return allow(event.uuid??event.args?.[0]?.uuid,false,true).catch(report);
    });
    const organizeMenu=logseq.App.registerCommand("block-context-menu-item",{key:"agent-workspace-organize-block",label:"工作台：允许 agent 润色并整理此工作原块"},({uuid}:{uuid:string})=>{if(!disposed)return allow(uuid,true).catch(report);});
    const offGraph = logseq.App.onCurrentGraphChanged(()=>{graphGeneration++;revoke();}), disposers: Array<() => void> = [offGraph];
    if(typeof readMenu==="function")disposers.push(readMenu);
    if(typeof organizeMenu==="function")disposers.push(organizeMenu);
    if (typeof menu === "function")
        disposers.push(menu);
    for (const [key, label, action] of [["agent-workspace-collaboration","工作台（高级）：单独指定 DSH 协作背景",async()=>ui.open()],["agent-workspace-guidance","工作台：编辑共同指导与项目差异",async()=>ui.open(undefined,true)],["agent-workspace-read","工作台：允许 agent 只读当前工作",async()=>allow(undefined,false,true)],["agent-workspace-files","工作台：允许 agent 写当前工作文件",allowFiles],["agent-workspace-organize", "工作台：允许 agent 润色并整理当前工作原块", async()=>allow(undefined,true)], ["agent-workspace-allow", "工作台：允许 Agent 维护当前块范围正文", allow], ["agent-workspace-stop", "工作台：停止 agent 工作连接", async () => { revoke(); }]] as const) {
        const off = logseq.App.registerCommandPalette({ key, label }, () => {
            if (!disposed)
                return action().catch(report);
        });
        if (typeof off === "function")
            disposers.push(off);
    }
    let openSequence = 0;
    const openWork = async (target?: string | ScopeLease["scope"], mode: "continue" | "new" = "continue", newTab = false, intent?:ReadingHandoff, collaborateTarget?: CollaborateTargetId): Promise<CollaborateHandoffResult> => {
        const sequence = ++openSequence, initialGraphGeneration = graphGeneration, initialGraph = graphIdentity(await logseq.App.getCurrentGraph());
        const check = async () => {
            if (disposed || sequence !== openSequence || graphGeneration !== initialGraphGeneration || graphIdentity(await logseq.App.getCurrentGraph()) !== initialGraph)
                throw new WorkspaceError("CONNECTION_REVOKED");
        };
        const selected = target ?? options.work?.readingAPI.read().scope ?? (await logseq.Editor.getCurrentBlock())?.uuid;
        if (!selected) throw new WorkspaceError("SOURCE_REQUIRED");
        const scope = typeof selected === "string" ? {graphId: initialGraph, rootUuid: selected} : selected;
        if (scope.graphId !== initialGraph) throw new WorkspaceError("SCOPE_MISMATCH");
        const resolved = await resolveDshTarget(scope, {getBlock: id => logseq.Editor.getBlock(id), formal: options.formalTarget ?? (async () => null), check});
        if(typeof selected!=="string"&&scope.kind!=="page"&&resolved.scope.rootUuid!==scope.rootUuid){
            const formal=await options.formalTarget?.(scope.rootUuid);await check();resolved.scope=scope;resolved.workRef=formal?{kind:"kernel",objectId:formal.objectId}:{kind:"logseq",graphId:scope.graphId,rootUuid:scope.rootUuid,sourceKind:"block"};
            if(formal)resolved.title=formal.title;else delete resolved.title;
        }
        if (resolved.scope.kind === 'page') resolved.workRef = await pageWorkRef(initialGraph, resolved.scope.rootUuid, () => {
            if (disposed || sequence !== openSequence || graphGeneration !== initialGraphGeneration) throw new WorkspaceError('CONNECTION_REVOKED');
        });
        if (!options.ensureDshWork) throw new WorkspaceError("MATERIALS_UNAVAILABLE");
        await options.ensureDshWork(resolved.scope, check); await check();
        const live = await readDescriptor(initialGraph); await check();
        if (!connection || connection.descriptor.instanceId !== live.descriptor.instanceId || !sameWorkScope(connection.binding.scope, resolved.scope)) {
            await allow(resolved.scope, false, true, true);
        }
        const value = connection; if (!value) throw new WorkspaceError("CHANNEL_UNAVAILABLE");
        await valid(value); await check();
        const block = resolved.scope.kind === "page" ? null : await logseq.Editor.getBlock(resolved.scope.rootUuid);
        const title = resolved.title ?? resolved.scope.pageName ?? block?.content?.split("\n")[0]?.slice(0, 180) ?? "Logseq 工作";
        const workKey = workKeyFor(resolved.scope);
        const privacyMode = localPrivacyFor(workKey);
        const response = await post(value.descriptor, "/plugin/collaborate", {
            connectionId: value.id,
            mode,
            title,
            workRef: resolved.workRef,
            workKey,
            privacyMode,
            ...(collaborateTarget ? {target: collaborateTarget} : {}),
            ...(newTab ? {newTab: true} : {}),
            ...(intent ? {intent} : {}),
        });
        const result = response.value as CollaborateHandoffResult;
        await valid(value); await check();
        if (result.target === "dsh" && result.url) await logseq.App.openExternalLink(result.url);
        else if (result.target === "dsh") void logseq.UI?.showMsg?.(`已在打开的 DSH 页面切到「${title.slice(0, 48)}」`, "success");
        return result;
    };
    const dshMenu = logseq.App.registerCommand("block-context-menu-item", {key: "agent-workspace-open-dsh-block", label: "在外部协作继续"}, (event: {uuid?: string; args?: Array<{uuid?: string}>}) => openWork(event.uuid ?? event.args?.[0]?.uuid).catch(report));
    const dshCommand = logseq.App.registerCommandPalette({key: "agent-workspace-open-dsh", label: "工作台：在默认协作目标继续"}, () => openWork().catch(report));
    if (typeof dshMenu === "function") disposers.push(dshMenu);
    const dshNewTab = logseq.App.registerCommandPalette({key: "agent-workspace-open-dsh-tab", label: "工作台：在新标签页打开 DSH"}, () => openWork(undefined, "continue", true, undefined, "dsh").catch(report));
    if (typeof dshNewTab === "function") disposers.push(dshNewTab);
    if (typeof dshCommand === "function") disposers.push(dshCommand);
    const connectRead=(target?:string|ScopeLease["scope"])=>allow(target,false,true);
    const todoCommand=logseq.App.registerCommandPalette({key:"agent-workspace-todo",label:"工作台：允许 agent 维护普通 TODO"},()=>{if(!disposed)return todoUI.open().catch(report);});
    if(typeof todoCommand==="function")disposers.push(todoCommand);
    const formatCommand=logseq.App.registerCommandPalette({key:"agent-workspace-format",label:"工作台：查看并整理行首格式"},()=>{if(!disposed)return formatUI.open().catch(report);});
    if(typeof formatCommand==="function")disposers.push(formatCommand);
    return { api: { status: () => ({ connected: connection !== null, binding: connection?.binding ?? null, formalWorkspace: connection?.binding.provider === "workspace" ? "connected" : "unavailable", permissions:permissions() }) }, local: {openWork,collaborateTargets,selectCollaborateTarget,setWorkPrivacy,runNoteTidy,listWritebackProposals,consumeWritebackProposal,stageState,stageAction,stageAnchor,stageOpenDsh,generateReading,readingProviders,selectReadingRoute,startReadingJob,readingJobStatus,ackReadingJob,cancelReadingJob,connect:allow,connectRead,allowFiles,allowTodo:()=>todoUI.open(),format:(root?:string)=>formatUI.open(root),collaborate:(root?:string|ScopeLease["scope"])=>ui.open(root),designReading:(root?:string|ScopeLease["scope"])=>ui.open(root,false,true),guidance:(root?:string|ScopeLease["scope"])=>ui.open(root,true),stop:()=>revoke()}, dispose: () => {
            if (disposed)
                return;
            disposed = true;
            revoke();
            ui.dispose();guidance.dispose();collaboration?.dispose();
            todoUI.dispose();
            formatUI.dispose();
            options.materials?.setDirectoryObserver(null);
            for (const off of disposers)
                off();
        } };
}
