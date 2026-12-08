import { sharedIoStore } from './store.ts';
import { withoutIo } from './context.ts';
import { resolveProject } from '../projects.ts';
import type { IoSettings } from '../../shared/io-activity.ts';

export function handleIoActivity(input: {
    projectConfig: string;
    scope: string;
    minutes: number;
    action: string;
    settings?: IoSettings;
}) {
    return withoutIo(() => {
        const project = resolveProject(input).configPath;
        const store = sharedIoStore();
        if (input.action === 'settings') {
            if (!input.settings) throw Error('io_settings_required');
            store.update(input.settings);
        }
        const selectedProject = input.scope === 'host' ? undefined : project;
        if (input.action === 'export') {
            return {
                name: 'workbench-io-activity.json',
                text: JSON.stringify(store.exportRecords(selectedProject), null, 2),
            };
        }
        return store.snapshot(selectedProject, input.minutes);
    });
}
