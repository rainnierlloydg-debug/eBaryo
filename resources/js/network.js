const offlineMessage = 'Check your Wi-Fi or mobile data connection, then try again.';
const connectionMessage = 'Unable to connect to the server. Check your connection and try again.';

export function connectionFeedback(message) {
    if (message === offlineMessage) return { title: 'No internet connection', message };
    if (message === connectionMessage) return { title: 'Connection problem', message };
    return null;
}

export async function networkFetch(...args) {
    try {
        return await fetch(...args);
    } catch (error) {
        if (error.name === 'AbortError') throw error;
        if (error instanceof TypeError) {
            throw new Error(globalThis.navigator?.onLine === false ? offlineMessage : connectionMessage, { cause: error });
        }
        throw error;
    }
}
