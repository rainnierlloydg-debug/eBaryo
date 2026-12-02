import { networkFetch } from './network.js';

export async function prepareDirectUploads(path, options, csrf) {
    if (document.querySelector('meta[name="direct-uploads"]')?.content !== 'enabled') return options;
    async function send(file, field) {
        const signedResponse = await networkFetch('/api/uploads/sign', {
            method: 'POST', credentials: 'same-origin',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-TOKEN': csrf },
            body: JSON.stringify({ route: path, field, name: file.name, size: file.size, type: file.type || 'application/octet-stream' }),
        });
        const signed = await signedResponse.json().catch(() => null);
        if (!signedResponse.ok) throw new Error(Object.values(signed?.errors ?? {}).flat().join(' ') || signed?.message || 'Unable to prepare upload.');
        const headers = {};
        for (const [name, value] of Object.entries(signed.headers)) {
            if (!['host', 'content-length'].includes(name.toLowerCase())) headers[name] = Array.isArray(value) ? value.join(', ') : value;
        }
        const uploaded = await networkFetch(signed.url, { method: 'PUT', headers, body: file, credentials: 'omit' });
        if (!uploaded.ok) throw new Error('The file upload did not finish. Please select the file and try again.');
        return signed.token;
    }
    if (options.body instanceof FormData) {
        const body = new FormData(); const references = [];
        for (const [field, value] of options.body.entries()) {
            if (value instanceof File && value.size) references.push({ field, token: await send(value, field) });
            else if (field === 'layout_html' && typeof value === 'string' && new Blob([value]).size > 1024 * 1024) {
                references.push({ field, token: await send(new File([value], 'layout.html', { type: 'text/html' }), field) });
            }
            else if (!(value instanceof File)) body.append(field, value);
        }
        if (references.length) body.append('_remote_uploads', JSON.stringify(references));
        return { ...options, body };
    }
    if (typeof options.body === 'string' && /\/document-draft$|\/template-draft$/.test(path)) {
        const data = JSON.parse(options.body);
        if (typeof data.content === 'string' && new Blob([data.content]).size > 3 * 1024 * 1024) {
            const token = await send(new File([data.content], 'draft.html', { type: 'text/html' }), 'content');
            return { ...options, body: JSON.stringify({ _remote_content: token }) };
        }
    }
    return options;
}
