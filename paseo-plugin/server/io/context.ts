import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { IO_TRIGGERS, type IoContext, type IoKind } from '../../shared/io-activity.ts';
export type IoEvent = IoContext & {
    at: number;
    kind: IoKind;
    operation: string;
    durationMs: number;
    queueMs: number;
    bytes?: number;
    error?: string;
    disposition?: 'reused' | 'joined';
    producer?: string;
};
export interface IoSink {
    record(event: IoEvent): void;
    /** Reusable aggregate counter; undefined retains detailed recording, null is off. */
    fileCounter?(context: IoContext, operation: string): IoFileCounter | null | undefined;
}
export type IoFileCounter = (durationMs: number, error?: unknown, bytes?: number) => void;
const noIo = (_error?: unknown, _bytes?: number) => {};
const scope = new AsyncLocalStorage<{
    sink?: IoSink;
    context: IoContext;
    silent?: boolean;
}>();
let fallback: {
    sink: IoSink;
    context: IoContext;
} | undefined;
export function configureIo(sink?: IoSink, project = '') { fallback = sink ? { sink, context: {id:randomUUID(),source:'service',trigger:'unknown',project} } : undefined; }
export function ioContext(): IoContext | undefined { return scope.getStore()?.context; }
export function ioRecordingPath() { return (scope.getStore()?.sink as {
    path?: string;
} | undefined)?.path || (fallback?.sink as {
    path?: string;
} | undefined)?.path; }
export function ioEnvelope() { const c = ioContext(); return c && scope.getStore()?.sink ? { ...c, recordingPath: (scope.getStore()?.sink as {
        path?: string;
    } | undefined)?.path } : undefined; }
const label = (value: unknown, max = 100) => typeof value === 'string' ? value.slice(0, max) : '';
export function withIo<T>(sink: IoSink | undefined, context: Partial<IoContext>, work: () => T): T {
    const old = scope.getStore();
    const next: IoContext = { id: label(context.id) || old?.context.id || randomUUID(), source: label(context.source) || old?.context.source || 'service', trigger: IO_TRIGGERS.includes(context.trigger!) ? context.trigger! : old?.context.trigger || 'unknown', project: label(context.project, 1000) || old?.context.project || fallback?.context.project || '', projectName: label(context.projectName) || old?.context.projectName, workspace: label(context.workspace) || old?.context.workspace, repository: label(context.repository, 1000) || old?.context.repository };
    return scope.run({ sink: sink || old?.sink || fallback?.sink, context: next, silent: old?.silent }, work);
}
export function withoutIo<T>(work: () => T): T { return scope.run({ context: scope.getStore()?.context || { id: '', source: '', trigger: 'unknown', project: '' }, silent: true }, work); }
export function startIo(kind: IoKind, operation: string, extra: {
    repository?: string;
    queueMs?: number;
} = {}) {
    const current = scope.getStore();
    const sink = current?.sink || fallback?.sink;
    if (!sink || current?.silent)
        return noIo;
    const inherited = current?.context || fallback!.context;
    const context = extra.repository ? {...inherited,repository:extra.repository} : inherited;
    if (kind === 'file' && sink.fileCounter) {
        let counter: IoFileCounter | null | undefined;
        try {counter = sink.fileCounter(context, operation);} catch {return noIo;}
        if (counter === null) return noIo;
        if (counter) {
            const started = performance.now(); let ended = false;
            return (error?: unknown, bytes?: number) => {
                if (ended) return; ended = true;
                try { counter(performance.now()-started,error,bytes); } catch { /* fail open */ }
            };
        }
    }
    const start = performance.now();
    let ended = false;
    return (error?: unknown, bytes?: number) => {
        if (ended)
            return;
        ended = true;
        const code = error && (typeof (error as any).code === 'string' ? (error as any).code : 'failed');
        try {
            sink.record({ ...context, at: Date.now(), kind, operation: operation.slice(0, 120), durationMs: performance.now() - start, queueMs: Math.max(0, extra.queueMs || 0), ...(bytes !== undefined && Number.isFinite(bytes) ? { bytes: Math.max(0, bytes) } : {}), ...(code ? { error: String(code).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) } : {}) });
        }
        catch { /* Recording never changes business results. */ }
    };
}
export function ioReuse(kind: IoKind, operation: string, disposition: 'reused' | 'joined', producer?: IoContext) {
    const current = scope.getStore();
    if (current?.silent)
        return;
    const sink = current?.sink || fallback?.sink;
    if (!sink)
        return;
    const context = current?.context || fallback!.context;
    try {
        sink.record({ ...context, at: Date.now(), kind, operation, durationMs: 0, queueMs: 0, disposition, producer: producer?.id });
    }
    catch { }
}
export async function ioAsync<T>(kind: IoKind, operation: string, work: () => Promise<T>, bytes?: (v: T) => number | undefined): Promise<T> { const end = startIo(kind, operation); try {
    const v = await work();
    end(undefined, bytes?.(v));
    return v;
}
catch (error) {
    end(error);
    throw error;
} }
