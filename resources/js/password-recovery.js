import { connectionFeedback } from './network.js';

export async function verifyPasswordOtp(api, payload) {
    try {
        return await api('/verify-password-otp', { method: 'POST', body: JSON.stringify(payload) });
    } catch (error) {
        if (!payload.verification_id || !connectionFeedback(error.message) || globalThis.navigator?.onLine === false) throw error;
        // This endpoint replays the same authorization for this session/attempt.
        // Other writes and validation failures are never retried here.
        await new Promise(resolve => setTimeout(resolve, 350));
        return api('/verify-password-otp', { method: 'POST', body: JSON.stringify(payload) });
    }
}
