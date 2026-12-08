import { ioAsync, startIo } from './context.ts';
/** Request metadata only. Never read/copy a response body, URL, headers or payload. */
export const ioFetch: typeof fetch = async (...args) => { const end = startIo('network', 'HTTP request'); try {
    const response = await globalThis.fetch(...args);
    end(response.ok ? undefined : { code: `HTTP_${response.status}` });
    return response;
}
catch (error) {
    end(error);
    throw error;
} };
