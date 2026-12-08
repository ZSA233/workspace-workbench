/** Counts are Workbench API executions, never physical disk IOPS. */
export type IoTrigger = 'open' | 'focus' | 'manual' | 'selection' | 'mutation' | 'task' | 'event' | 'unknown';
export type IoKind = 'git' | 'process' | 'file' | 'network' | 'connection';
export type IoContext = {
    id: string;
    source: string;
    trigger: IoTrigger;
    project: string;
    projectName?: string;
    workspace?: string;
    repository?: string;
};
export type IoCount = {
    actual: number;
    failures: number;
    reused: number;
    joined: number;
    durationMs: number;
    queueMs: number;
    bytes: number;
    knownBytes: number;
};
export type IoGroup = IoCount & {
    kind: IoKind;
    operation: string;
    source: string;
    trigger: IoTrigger;
    project: string;
};
export type IoDetail = IoContext & IoCount & {
    at: number;
    kind: IoKind;
    operation: string;
    error?: string;
    sampleId?: string;
    consumers: string[];
    aggregate?: boolean;
};
export type IoSettings = {
    enabled: boolean;
    retentionDays: number;
    maxBytes: number;
    detailUntil: number;
};
export type IoSnapshot = {
    protocol: 1;
    at: number;
    from: number;
    project?: string;
    settings: IoSettings;
    totals: IoCount;
    peak: number;
    groups: IoGroup[];
    details: IoDetail[];
    minutes: {
        at: number;
        actual: number | null;
        failures: number;
        coveredMs: number;
    }[];
    series?: Partial<Record<IoKind, Array<{at:number;actual:number|null}>>>;
    coverage: {
        from: number;
        to: number;
    }[];
    storage: {
        bytes: number;
        limit: number;
        dropped: number;
        sampledOut: number;
        flushes: number;
        writeMs: number;
        pending: number;
        error?: string;
    };
};
export const IO_DEFAULTS: IoSettings = { enabled: true, retentionDays: 7, maxBytes: 16 * 1024 * 1024, detailUntil: 0 };
export const IO_TRIGGERS: IoTrigger[] = ['open', 'focus', 'manual', 'selection', 'mutation', 'task', 'event', 'unknown'];
export const emptyIoCount = (): IoCount => ({ actual: 0, failures: 0, reused: 0, joined: 0, durationMs: 0, queueMs: 0, bytes: 0, knownBytes: 0 });
