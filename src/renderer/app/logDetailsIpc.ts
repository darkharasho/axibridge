/**
 * Fetch a log's full details from main.
 *
 * Main sends details as a JSON string (`detailsJson`) because contextBridge
 * copies an object-graph reply one object at a time, which froze the renderer
 * for minutes on a crash-restore re-fetch. Parsing here, on the page side, is
 * one fast `JSON.parse`. A plain `details` object is still accepted so test
 * doubles and any older reply shape keep working.
 */
export type LogDetailsResult = { success: boolean; details?: any; error?: string; terminal?: boolean };

export const fetchLogDetailsFromMain = async (filePath: string): Promise<LogDetailsResult> => {
    const reply = await window.electronAPI.getLogDetails({ filePath });
    if (!reply?.success) return reply ?? { success: false, error: 'No reply.' };
    if (reply.details !== undefined) return reply;
    if (typeof reply.detailsJson !== 'string') return { success: false, error: 'Details reply had no payload.' };
    try {
        return { success: true, details: JSON.parse(reply.detailsJson) };
    } catch (err) {
        return { success: false, error: `Details reply was not valid JSON: ${String(err)}` };
    }
};
