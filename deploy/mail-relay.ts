// Deployment substitutes verifier hashes, never plaintext credentials.
const TOKEN_SHA256 = '__TOKEN_SHA256__';
const SENDER_SHA256 = '__SENDER_SHA256__';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const digest = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const email = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value) && value.length <= 254;

export async function smtpDeliver(input: { username: string; password: string; probe?: boolean; from?: string; to?: string[]; raw?: string }) {
    const connection = await Deno.connectTls({ hostname: 'smtp.gmail.com', port: 465 });
    let buffered = '';
    async function reply(expected: number) {
        let lines = 0;
        for (;;) {
            while (!buffered.includes('\r\n')) {
                const bytes = new Uint8Array(8192);
                const read = await connection.read(bytes);
                if (read === null) throw new Error('SMTP connection closed');
                buffered += decoder.decode(bytes.subarray(0, read), { stream: true });
                if (buffered.length > 65536) throw new Error('SMTP reply too large');
            }
            const end = buffered.indexOf('\r\n');
            const line = buffered.slice(0, end); buffered = buffered.slice(end + 2);
            if (++lines > 100 || !/^\d{3}[ -]/.test(line)) throw new Error('Invalid SMTP reply');
            if (line[3] === ' ') {
                if (Number(line.slice(0, 3)) !== expected) throw new Error('SMTP operation rejected');
                return;
            }
        }
    }
    async function write(value: string | Uint8Array) {
        const bytes = typeof value === 'string' ? encoder.encode(value) : value;
        let offset = 0;
        while (offset < bytes.length) offset += await connection.write(bytes.subarray(offset));
    }
    async function command(value: string, expected: number) { await write(value + '\r\n'); await reply(expected); }
    const timeout = setTimeout(() => { try { connection.close(); } catch {} }, 18000);
    try {
        await reply(220);
        await command('EHLO ebaryo.local', 250);
        await command('AUTH LOGIN', 334);
        await command(btoa(input.username), 334);
        await command(btoa(input.password), 235);
        if (input.probe) { await command('QUIT', 221); return; }
        await command(`MAIL FROM:<${input.from}>`, 250);
        for (const recipient of input.to!) await command(`RCPT TO:<${recipient}>`, 250);
        await command('DATA', 354);
        const raw = atob(input.raw!).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
        const wire = raw.replace(/\r\n$/, '') + '\r\n.\r\n';
        await write(Uint8Array.from(wire, character => character.charCodeAt(0)));
        await reply(250);
        // Delivery is confirmed at 250; a disconnect during QUIT must not invite retries.
        try { await command('QUIT', 221); } catch {}
    } finally { clearTimeout(timeout); try { connection.close(); } catch {} }
}

Deno.serve(async (request: Request) => {
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    if (!token || token.length > 256 || await digest(token) !== TOKEN_SHA256) return json({ error: 'Unauthorized' }, 401);
    if (Number(request.headers.get('content-length') ?? 0) > 1500000) return json({ error: 'Payload too large' }, 413);
    let input;
    try {
        const text = await request.text();
        if (text.length > 1500000) return json({ error: 'Payload too large' }, 413);
        input = JSON.parse(text);
    } catch { return json({ error: 'Invalid request' }, 400); }
    if (!input || !email(input.username) || await digest(input.username) !== SENDER_SHA256 || typeof input.password !== 'string' || !/^[A-Za-z0-9 ]{8,128}$/.test(input.password)) return json({ error: 'Invalid sender' }, 400);
    if (input.probe !== true && (input.from !== input.username || !Array.isArray(input.to) || !input.to.length || input.to.length > 5 || !input.to.every(email) || typeof input.raw !== 'string' || input.raw.length > 1400000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.raw))) return json({ error: 'Invalid message' }, 400);
    try {
        await smtpDeliver(input);
        return json(input.probe === true ? { verified: true } : { sent: true });
    } catch { return json({ error: 'Email provider connection or delivery failed' }, 502); }
});
