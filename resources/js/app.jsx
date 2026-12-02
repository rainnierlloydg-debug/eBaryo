import { networkFetch, connectionFeedback } from './network.js';
import { verifyPasswordOtp } from './password-recovery.js';
import { prepareDirectUploads } from './direct-uploads';
import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import './resident-admin-modal.css';
import './sidebar-layout.css';
import './overview.css';
async function renderWordTemplate(...args) {
    const renderer = await import('./word-template');
    return renderer.renderWordTemplate(...args);
}

const isGmailEmail = value => /^[a-z0-9]+(?:\.[a-z0-9]+)*(?:\+[a-z0-9._-]+)?@gmail\.com$/i.test(value.trim());

const csrf = document.querySelector('meta[name="csrf-token"]')?.content ?? '';
const ConfirmationContext = createContext(null);

function useConfirm() {
    const confirm = useContext(ConfirmationContext);
    if (!confirm) throw new Error('ConfirmationProvider is missing.');
    return confirm;
}

function ConfirmationProvider({ children }) {
    const [dialog, setDialog] = useState(null);
    const resolver = useRef(null);

    function confirm(options) {
        return new Promise((resolve) => {
            resolver.current = resolve;
            setDialog(options);
        });
    }

    function resolve(accepted) {
        resolver.current?.(accepted);
        resolver.current = null;
        setDialog(null);
    }

    return <ConfirmationContext.Provider value={confirm}>
        {children}
        {dialog && <ConfirmationDialog {...dialog} onResolve={resolve} />}
    </ConfirmationContext.Provider>;
}

function ConfirmationDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, onResolve }) {
    useEffect(() => {
        function handleKeyDown(event) {
            if (event.key === 'Escape') onResolve(false);
        }
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onResolve]);

    return createPortal(<div className="confirmation-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onResolve(false); }}>
        <section className="confirmation-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirmation-title" aria-describedby="confirmation-message">
            <div className="confirm-header"><span className={`confirm-icon ${danger ? 'confirm-danger' : 'confirm-warning'}`} aria-hidden="true">!</span><div><p className="eyebrow">CONFIRM ACTION</p><h2 id="confirmation-title">{title}</h2></div></div>
            <p className="confirm-message" id="confirmation-message">{message}</p>
            <div className="confirm-actions"><button className="button button-outline" type="button" autoFocus onClick={() => onResolve(false)}>{cancelLabel}</button><button className={`button ${danger ? 'button-danger' : 'button-primary'}`} type="button" onClick={() => onResolve(true)}>{confirmLabel}</button></div>
        </section>
    </div>, document.body);
}

async function api(path, options = {}) {
    options = await prepareDirectUploads(path, options, csrf);
    const headers = { Accept: 'application/json', 'X-CSRF-TOKEN': csrf, ...(options.headers ?? {}) };
    if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const response = await networkFetch(`/api${path}`, { credentials: 'same-origin', ...options, headers });
    const payload = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
        const protectedPage = !['/', '/login', '/register', '/forgot-password', '/reset-password', '/registration-submitted', '/confirm-registration-email'].includes(window.location.pathname);
        if ((response.status === 401 || response.status === 419) && protectedPage) {
            window.location.assign('/login?expired=1');
            throw new Error('Please sign in again to continue.');
        }
        if (response.status === 419) throw new Error('Your session has expired. Refresh this page, then try again.');
        const attempts = payload?.attempts_remaining === undefined ? '' : ` ${payload.attempts_remaining} verification attempts remaining.`;
        const details = Object.values(payload?.errors ?? {}).flat().join(' ');
        const error = new Error((details || payload?.message || 'Something went wrong. Please try again.') + attempts);
        error.registrationStatus = payload?.registration_status;
        error.registrationChallenge = payload?.registration_token ? payload : null;
        error.fieldErrors = payload?.errors;
        throw error;
    }
    if (options.method === 'PATCH' && /^\/notifications\/(?:read-all|\d+\/read)$/.test(path)) window.dispatchEvent(new Event('notifications-updated'));
    if ((!options.method || options.method === 'GET') && /^\/admin\/(?:requests|reports)\/\d+$/.test(path) || options.method === 'PATCH' && path === '/admin/reports/read-all') window.dispatchEvent(new Event('notifications-updated'));
    return payload;
}

function useLoad(path, refreshEvery = 0) {
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [reload, setReload] = useState(0);
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        let alive = true;
        const controller = new AbortController();
        let refreshing = false;
        async function backgroundRefresh() {
            if (refreshing || document.hidden || !navigator.onLine) return;
            refreshing = true;
            try {
                const result = await api(path, { signal: controller.signal });
                if (alive) { setData(result); setError(''); }
            } catch (e) { if (alive) setError(e.message); }
            finally { refreshing = false; }
        }
        setLoading(true);
        api(path, { signal: controller.signal }).then((result) => { if (alive) { setData(result); setError(''); } }).catch((e) => { if (alive) setError(e.message); }).finally(() => { if (alive) setLoading(false); });
        const timer = refreshEvery ? window.setInterval(backgroundRefresh, refreshEvery) : null;
        if (refreshEvery) { window.addEventListener('focus', backgroundRefresh); document.addEventListener('visibilitychange', backgroundRefresh); }
        return () => {
            alive = false; controller.abort();
            if (timer) window.clearInterval(timer);
            window.removeEventListener('focus', backgroundRefresh);
            document.removeEventListener('visibilitychange', backgroundRefresh);
        };
    }, [path, reload, refreshEvery]);
    return { data, error, loading, refresh: () => setReload((value) => value + 1) };
}

function App() {
    const path = window.location.pathname;
    const publicPage = ['/', '/login', '/register', '/forgot-password', '/reset-password', '/registration-submitted', '/confirm-registration-email'].includes(path);
    const bootstrapNode = document.getElementById('app-bootstrap');
    const bootstrapUser = bootstrapNode ? JSON.parse(bootstrapNode.textContent) : null;
    const [user, setUser] = useState(bootstrapUser);
    const [checking, setChecking] = useState(!bootstrapUser && !publicPage);
    useEffect(() => {
        if (bootstrapUser || publicPage) return;
        api('/me').then(setUser).catch(() => setUser(null)).finally(() => setChecking(false));
    }, [path]);
    if (path === '/') return <LandingPage />;
    if (checking) return <div className="boot" role="status"><span>Loading System</span></div>;
    if (['/forgot-password', '/reset-password'].includes(path)) return <PasswordRecovery />;
    if (path === '/confirm-registration-email') return <RegistrationEmailConfirmation />;
    if (!user) return <AuthScreen path={path} />;
    return <ConfirmationProvider>{user.role === 'admin' ? <AdminShell user={user} /> : <ResidentShell user={user} onUserChange={setUser} />}</ConfirmationProvider>;
}

function Icon({ name, className = '' }) {
    const paths = {
        dashboard: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
        document: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h5',
        history: 'M3 11a9 9 0 1 1 2.6 7 M3 4v7h7 M12 7v5l3 2',
        bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
        profile: 'M20 21v-2a7 7 0 0 0-14 0v2 M17 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
        settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z',
        arrow: 'M5 12h14 M13 6l6 6-6 6',
        logout: 'M9 4H4v16h5 M14 8l4 4-4 4 M8 12h10',
        reports: 'M4 3v18h17 M8 16v-5 M13 16V6 M18 16V9',
        building: 'M3 10l9-7 9 7 M5 10h14v11H5z M9 21v-7h6v7 M9 10h.01 M15 10h.01 M2 21h20',
        lock: 'M5 10h14v11H5z M8 10V6a4 4 0 0 1 8 0v4 M12 14v3',
    };
    return <svg className={`ui-icon ${className}`} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.document} /></svg>;
}

function SystemLogo({ decorative = false }) {
    return <img className="system-logo" src="/images/macatoc-logo.webp" alt={decorative ? '' : 'Barangay Macatoc logo'} width="206" height="206" decoding="async" />;
}

function LandingPage() {
    return <div className="landing-page">
        <header className="landing-header">
            <div className="landing-header-inner">
                <div className="landing-brand">
                    <span className="civic-mark system-logo-holder"><SystemLogo /></span>
                    <div>
                    <strong>Barangay Victoria</strong>
                    <span>Document Request System</span>
                    </div>
                </div>
            </div>
        </header>
        <main className="landing-main">
            <section className="landing-hero">
                <div className="landing-copy"><p className="service-kicker">WELCOME TO YOUR COMMUNITY PORTAL</p><h1>Barangay services,<span>closer to home.</span></h1><p className="service-description">Request documents, follow their progress, and stay connected with Barangay Victoria. Everything you need, in one place.</p>
                <div className="landing-actions">
                    <a className="landing-button landing-button-primary" href="/register">Register <Icon name="arrow" /></a>
                    <a className="landing-button landing-button-outline" href="/login">Login <Icon name="lock" /></a>
                </div>
                </div>
                <div className="landing-art" aria-hidden="true"><div className="civic-orbit orbit-one" /><div className="civic-orbit orbit-two" /><div className="civic-emblem system-logo-holder"><SystemLogo decorative /></div><span className="art-document"><Icon name="document" /></span><span className="art-lock"><Icon name="lock" /></span></div>
            </section>
            <section className="service-steps" aria-label="How it works">
                <article><span>01</span><div><h2>Create your account</h2><p>Register and submit your ID for barangay review.</p></div></article>
                <article><span>02</span><div><h2>Request a document</h2><p>Choose a service and review your request before sending.</p></div></article>
                <article><span>03</span><div><h2>Track and collect</h2><p>Follow updates and collect your document when it is ready.</p></div></article>
            </section>
        </main>
        <footer className="service-footer">eBaryo · Helping our community, one request at a time.</footer>
    </div>;
}

function AuthScreen({ path }) {
    const mode = path === '/register' ? 'register' : 'login';
    const [verification, setVerification] = useState(() => {
        if (!['/register', '/registration-submitted'].includes(path)) return null;
        try { return JSON.parse(sessionStorage.getItem('ebaryo-registration-email') || 'null'); } catch { return null; }
    });
    useEffect(() => {
        let registrationId = verification?.registration_id ?? Number(verification?.status_path?.match(/\/status\/(\d+)/)?.[1]);
        try { registrationId ||= Number(sessionStorage.getItem('ebaryo-original-registration')); } catch { /* Storage may be unavailable. */ }
        if (verification && registrationId) { window.name = 'ebaryo-registration'; try { sessionStorage.setItem('ebaryo-original-registration', String(registrationId)); } catch { /* Storage may be unavailable. */ } }
        if (window.name !== 'ebaryo-registration') return;
        if (!registrationId || !('BroadcastChannel' in window)) return;
        const channel = new BroadcastChannel('ebaryo-registration-navigation');
        channel.onmessage = ({ data }) => {
            if (data?.type !== 'return-to-login' || data.registration_id !== registrationId || typeof data.request_id !== 'string') return;
            channel.postMessage({ type: 'login-returned', request_id: data.request_id });
            try { sessionStorage.removeItem('ebaryo-registration-email'); } catch { /* Storage may be unavailable. */ }
            window.focus();
            window.location.assign('/login');
        };
        return () => channel.close();
    }, [verification?.registration_id, verification?.status_path]);
    function rememberChallenge(challenge) {
        window.name = 'ebaryo-registration';
        try { sessionStorage.setItem('ebaryo-original-registration', String(challenge.registration_id ?? Number(challenge.status_path?.match(/\/status\/(\d+)/)?.[1]))); } catch { /* Storage may be unavailable. */ }
        const next = { ...challenge, resend_at: Date.now() + (challenge.resend_after ?? 60) * 1000 };
        try { sessionStorage.setItem('ebaryo-registration-email', JSON.stringify(next)); } catch { /* Verification still works without browser storage. */ }
        setVerification(next);
        window.history.replaceState(null, '', '/registration-submitted');
    }
    const [error, setError] = useState(new URLSearchParams(window.location.search).has('expired') ? 'Your session has expired. Please sign in again.' : '');
    const [busy, setBusy] = useState(false);
    const [loginResult, setLoginResult] = useState(null);
    const [fieldErrors, setFieldErrors] = useState({});
    const loginForm = useRef(null);
    const focusInvalidField = useRef(false);
    useEffect(() => {
        if (focusInvalidField.current) {
            loginForm.current?.querySelector('[aria-invalid="true"]')?.focus();
            focusInvalidField.current = false;
        }
    }, [fieldErrors]);
    function clearFieldError(event) {
        const name = event.target.name;
        setFieldErrors(current => {
            const next = { ...current };
            delete next[name];
            if (name === 'password') delete next.password_confirmation;
            return next;
        });
    }
    function acknowledgeLogin() {
        if (loginResult?.redirect) { window.location.assign(loginResult.redirect); return; }
        setLoginResult(null);
        loginForm.current?.querySelector('input[name="email"]')?.focus();
    }
    async function submit(event) {
        event.preventDefault();
        if (busy || loginResult) return;
        setError(''); setFieldErrors({}); setBusy(true);
        const form = new FormData(event.currentTarget);
        if (mode === 'register' && !isGmailEmail(String(form.get('email') || ''))) {
            focusInvalidField.current = true;
            setFieldErrors({ email: ['Enter a valid email address ending in @gmail.com.'] });
            setBusy(false); return;
        }
        try {
            if (mode === 'register') {
                const challenge = await api('/register', { method: 'POST', body: form });
                rememberChallenge(challenge);
            } else {
                const result = await api('/login', { method: 'POST', body: JSON.stringify({ email: form.get('email'), password: form.get('password') }) });
                setLoginResult({ title: 'Login Success', message: result.user?.role === 'resident' ? 'Your registration is Approved. You can now access your dashboard.' : 'You have signed in successfully.', redirect: result.redirect });
            }
        } catch (e) {
            if (e.registrationChallenge) rememberChallenge(e.registrationChallenge);
            else if (mode === 'login') setLoginResult({ title: ({ pending: 'Registration Pending', rejected: 'Registration Rejected', deactivated: 'Account Deactivated' })[e.registrationStatus] || 'Unable to sign in', message: e.message });
            else if (e.fieldErrors && Object.keys(e.fieldErrors).length) {
                const errors = { ...e.fieldErrors };
                const confirmationErrors = errors.password?.filter(message => /confirmation/i.test(message)) ?? [];
                if (confirmationErrors.length) {
                    errors.password_confirmation = confirmationErrors;
                    errors.password = errors.password.filter(message => !/confirmation/i.test(message));
                    if (!errors.password.length) delete errors.password;
                }
                focusInvalidField.current = true;
                setFieldErrors(errors);
            } else setError(e.message);
        } finally { setBusy(false); }
    }
    if (verification || path === '/registration-submitted') return <RegistrationSubmitted challenge={verification} onChallenge={rememberChallenge} />;
    return <main className={`auth-layout auth-flow ${mode === 'register' ? 'auth-register' : 'auth-login'}`}>
        <section className="auth-panel">
            <div className="auth-form-wrap">
                <a className="auth-back" href="/">← Back</a>
                <div className="auth-heading-icon system-logo-holder"><SystemLogo /></div>
                <h2>{mode === 'register' ? 'Registration Form' : 'Login Form'}</h2>
                <form className="form-stack" ref={loginForm} onSubmit={submit} onChange={mode === 'register' ? clearFieldError : undefined} noValidate>
                    {mode === 'register' && <>
                        <Field label="First name" error={fieldErrors.first_name}><input name="first_name" autoComplete="given-name" onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^\p{L}\p{M} ]/gu, ''); }} title="Letters and spaces only." maxLength="75" required /></Field>
                        <Field label="Last name" error={fieldErrors.last_name}><input name="last_name" autoComplete="family-name" onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^\p{L}\p{M} ]/gu, ''); }} title="Letters and spaces only." maxLength="75" required /></Field>
                    </>}
                    <Field label="Email address" error={fieldErrors.email} hint={mode === 'register' ? 'Use an email address ending in @gmail.com.' : undefined}><input name="email" type="email" autoComplete="email" placeholder={mode === 'register' ? 'yourname@gmail.com' : undefined} required /></Field>
                    {mode === 'login' && <Field label="Password" passwordToggle={false}><input name="password" type="password" autoComplete="current-password" required /></Field>}
                    {mode === 'register' && <>
                        <Field label="Contact number" error={fieldErrors.phone}><input name="phone" type="tel" autoComplete="tel" inputMode="numeric" onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^0-9]/g, '').slice(0, 11); }} pattern="09[0-9]{9}" title="Enter 11 digits starting with 09 (e.g. 09123456789)." maxLength="11" required /></Field>
                        <Field label="Barangay" error={fieldErrors.barangay}><input name="barangay" autoComplete="address-level3" maxLength="100" required /></Field>
                        <Field label="Sitio" error={fieldErrors.sitio}><input name="sitio" maxLength="100" required /></Field>
                        <Field label="National ID (Front)" error={fieldErrors.national_id_front}><input name="national_id_front" type="file" accept="image/jpeg,image/png" required /></Field>
                        <Field label="National ID (Back)" error={fieldErrors.national_id_back}><input name="national_id_back" type="file" accept="image/jpeg,image/png" required /></Field>
                        <p className="muted">Your account details and ID are used to verify your registration and process barangay document requests. Only authorized barangay personnel can review submitted IDs.</p>
                        <Field label="Password" error={fieldErrors.password} passwordToggle={false}><input name="password" type="password" autoComplete="new-password" minLength="8" required /></Field>
                        <Field label="Confirm password" error={fieldErrors.password_confirmation} passwordToggle={false}><input name="password_confirmation" type="password" autoComplete="new-password" minLength="8" required /></Field>
                    </>}
                    {error && <Notice kind="error">{error}</Notice>}
                    <button className="button button-primary button-wide" disabled={busy || !!loginResult}>{busy ? (mode === 'register' ? 'Sending confirmation email…' : 'Please wait…') : mode === 'register' ? 'Register Account' : 'Login'}</button>
                </form>
                {mode === 'login' && <p className="auth-recovery-link"><a href="/forgot-password">Forgot password?</a></p>}
            </div>
        </section>
        {loginResult && <div className="confirmation-backdrop"><section className="confirmation-dialog" role="alertdialog" aria-modal="true" aria-labelledby="login-result-title" aria-describedby="login-result-message"><h2 id="login-result-title">{loginResult.title}</h2><p id="login-result-message" className="confirm-message">{loginResult.message}</p><div className="confirm-actions"><button className="button button-primary" type="button" autoFocus onClick={acknowledgeLogin}>OK</button></div></section></div>}
    </main>;
}

function RegistrationEmailConfirmation() {
    const [isOriginalWindow] = useState(() => {
        try { return window.name === 'ebaryo-registration' && !!sessionStorage.getItem('ebaryo-registration-email'); } catch { return false; }
    });
    const [registrationId, setRegistrationId] = useState(null);
    const [returning, setReturning] = useState(false);
    const [returnMessage, setReturnMessage] = useState('');
    const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
    const [completed, setCompleted] = useState(false);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [error, setError] = useState('');
    async function confirm() {
        if (busyRef.current || completed) return;
        busyRef.current = true; setBusy(true); setError('');
        try {
            const result = await api('/register/verify-email', { method: 'POST', body: JSON.stringify({ confirmation_token: token }) });
            setRegistrationId(result.registration_id);
            try { sessionStorage.removeItem('ebaryo-registration-email'); } catch { /* Storage may be unavailable. */ }
            window.history.replaceState(null, '', '/confirm-registration-email');
            setCompleted(true);
        } catch (error) { setError(error.message); }
        finally { busyRef.current = false; setBusy(false); }
    }
    async function goToLogin(event) {
        event.preventDefault();
        if (returning) return;
        if (isOriginalWindow) {
            window.location.assign('/login');
            return;
        }
        if (!registrationId || !('BroadcastChannel' in window)) {
            setReturnMessage('Please return to your original eBaryo window to sign in.');
            return;
        }
        setReturning(true);
        const channel = new BroadcastChannel('ebaryo-registration-navigation');
        const requestId = crypto.randomUUID();
        const returned = await new Promise(resolve => {
            const timeout = setTimeout(() => resolve(false), 1500);
            channel.onmessage = ({ data }) => {
                if (data?.type === 'login-returned' && data.request_id === requestId) {
                    clearTimeout(timeout); resolve(true);
                }
            };
            channel.postMessage({ type: 'return-to-login', registration_id: registrationId, request_id: requestId });
        });
        channel.close();
        if (!returned) {
            setReturnMessage('Your original eBaryo window could not be reached. Please switch back to the eBaryo tab to sign in.');
            setReturning(false);
            return;
        }
        // Focus the named eBaryo window explicitly: closing alone can select the mail tab.
        const originalWindow = window.open('', 'ebaryo-registration');
        if (originalWindow) originalWindow.focus();
        window.close();
        setReturnMessage('The login page is now open in your original window. You can close this confirmation tab.');
        setReturning(false);
    }
    return <main className="auth-layout auth-flow registration-verification"><section className="auth-panel"><div className="auth-form-wrap">
        <div className="auth-heading-icon system-logo-holder"><SystemLogo /></div>
        {completed ? <><h2>Email confirmed</h2><p>Your registration has been sent to the Barangay Admin for review.</p><p>You can sign in only after the admin approves your account and National ID.</p><button type="button" className="button button-primary button-wide" disabled={returning} onClick={goToLogin}>{returning ? 'Returning to login...' : 'Go to login'}</button>{returnMessage && <p role="status">{returnMessage}</p>}</> : <>
            <h2>Did you register for eBaryo?</h2><p>Confirm that this registration is yours. Your details will then be sent to the Barangay Admin for approval.</p>
            {error && <div role="alert"><Notice kind="error">{error}</Notice></div>}
            {/^[a-zA-Z0-9]{64}$/.test(token) ? <Button type="button" kind="button-primary button-wide" disabled={busy} onClick={confirm}>{busy ? 'Confirming...' : 'Yes, this is me'}</Button> : <Notice kind="error">Open the confirmation link from your email. If it has expired, sign in to request a new email.</Notice>}
            <p><a href="/login">Back to login</a></p><p className="muted">If you did not register, close this page without confirming.</p>
        </>}
    </div></section></main>;
}

function RegistrationSubmitted({ challenge, onChallenge }) {
    const [completed, setCompleted] = useState(challenge?.email_confirmed === true);
    useEffect(() => {
        if (!challenge?.status_path || completed) return;
        let alive = true, checking = false;
        const controller = new AbortController();
        const started = Date.now();
        async function checkConfirmation() {
            if (!alive || checking || Date.now() - started > 3600000) return;
            checking = true;
            try {
                const result = await api(challenge.status_path.replace(/^\/api/, ''), { signal: controller.signal });
                if (alive && result.email_confirmed) {
                    setCompleted(true);
                    try { sessionStorage.setItem('ebaryo-registration-email', JSON.stringify({ ...challenge, email_confirmed: true })); } catch { /* Storage may be unavailable. */ }
                }
            } catch { /* A temporary connection failure can be retried without disrupting this page. */ }
            finally { checking = false; }
        }
        checkConfirmation();
        const timer = setInterval(checkConfirmation, 5000);
        window.addEventListener('focus', checkConfirmation);
        document.addEventListener('visibilitychange', checkConfirmation);
        return () => { alive = false; controller.abort(); clearInterval(timer); window.removeEventListener('focus', checkConfirmation); document.removeEventListener('visibilitychange', checkConfirmation); };
    }, [challenge?.status_path, completed]);
    const [email, setEmail] = useState(challenge?.email ?? '');
    const [editingEmail, setEditingEmail] = useState(false);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [clock, setClock] = useState(Date.now());
    useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, []);
    const cooldown = Math.max(0, Math.ceil(((challenge?.resend_at ?? 0) - clock) / 1000));
    async function action(kind, event) {
        event?.preventDefault();
        if (!challenge || busyRef.current || cooldown > 0) return;
        if (kind === 'change' && !isGmailEmail(email)) { setError('Enter a valid email address ending in @gmail.com.'); return; }
        busyRef.current = true; setBusy(true); setError(''); setMessage('');
        try {
            const result = await api(kind === 'change' ? '/register/change-email' : '/register/resend-email', {
                method: 'POST', body: JSON.stringify({ registration_token: challenge.registration_token, ...(kind === 'change' ? { email: email.trim() } : {}) }),
            });
            onChallenge(result); setEmail(result.email); setEditingEmail(false); setClock(Date.now());
            setMessage('A new confirmation email has been sent. Use the latest link from your inbox.');
        } catch (error) { setError(error.message); }
        finally { busyRef.current = false; setBusy(false); }
    }
    return <main className="auth-layout auth-flow registration-verification"><section className="auth-panel"><div className="auth-form-wrap">
        <a className="auth-back" href="/login">Back to login</a>
        <div className="auth-heading-icon system-logo-holder"><SystemLogo /></div>
        {completed ? <><h2>Email confirmed</h2><p>Your registration has been sent to the Barangay Admin for review.</p><p>You can sign in only after the admin approves your account and National ID.</p><a className="button button-primary button-wide" href="/login">Go to login</a></> : !challenge ? <><h2>Confirm your email</h2><p>Start registration or sign in with your registration email and password to request a confirmation email.</p><a className="button button-primary button-wide" href="/register">Register an account</a></> : <>
            <h2>Registration submitted</h2><p>We sent a confirmation email to <strong>{challenge.email}</strong>.</p><p>Open the email and click <strong>Yes, this is me</strong>, then confirm your registration on the page that opens. The link expires in 10 minutes.</p><p className="muted">Once you accept that this registration is yours, it will be sent automatically to the Barangay Admin for approval. Check your Spam or Junk folder if you cannot find the email.</p>
            {error && <div role="alert"><Notice kind="error">{error}</Notice></div>}{message && <p role="status">{message}</p>}
            <div className="registration-email-actions"><Button type="button" kind="button-outline" disabled={busy || cooldown > 0} onClick={() => action('resend')}>{cooldown > 0 ? 'Resend email (' + cooldown + 's)' : 'Resend confirmation email'}</Button><Button type="button" kind="button-outline" disabled={busy} onClick={() => { setEmail(challenge.email); setEditingEmail(!editingEmail); setError(''); }}>Change email address</Button></div>
            {editingEmail && <form className="form-stack registration-change-email" onSubmit={event => action('change', event)}><Field label="Correct email address" hint="Use an email address ending in @gmail.com."><input name="email" type="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={255} required disabled={busy} /></Field><Button type="submit" kind="button-primary" disabled={busy || cooldown > 0}>{cooldown > 0 ? 'Send new email in ' + cooldown + 's' : 'Save email and send confirmation'}</Button></form>}
        </>}
    </div></section></main>;
}

function PasswordRecovery() {
    const verificationAttempt = useRef(null);
    const [email, setEmail] = useState('');
    const [sent, setSent] = useState(false);
    const [resetToken, setResetToken] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [fieldErrors, setFieldErrors] = useState({});
    const [done, setDone] = useState(false);
    const [resendAt, setResendAt] = useState(0);
    const [seconds, setSeconds] = useState(0);
    const formRef = useRef(null);
    const focusInvalid = useRef(false);
    useEffect(() => {
        if (focusInvalid.current) {
            formRef.current?.querySelector('[aria-invalid="true"]')?.focus();
            focusInvalid.current = false;
        }
    }, [fieldErrors]);
    useEffect(() => {
        const tick = () => setSeconds(Math.max(0, Math.ceil((resendAt - Date.now()) / 1000)));
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [resendAt]);
    function showError(problem) {
        if (!problem.fieldErrors) { setError(problem.message); return; }
        const errors = { ...problem.fieldErrors };
        if (errors.reset_token) {
            setResetToken('');
            setSent(false);
            setResendAt(0);
            setError(errors.reset_token.join(' '));
            return;
        }
        if (errors.password?.some(text => /confirmation/i.test(text))) {
            errors.password_confirmation = errors.password.filter(text => /confirmation/i.test(text));
            errors.password = errors.password.filter(text => !/confirmation/i.test(text));
            if (!errors.password.length) delete errors.password;
        }
        focusInvalid.current = true;
        setFieldErrors(errors);
    }
    function clearFieldError(event) {
        if (event.target.name === 'otp' || event.target.name === 'email') verificationAttempt.current = null;
        const name = event.target.name;
        setFieldErrors(current => {
            const next = { ...current };
            delete next[name];
            if (name === 'password') delete next.password_confirmation;
            return next;
        });
    }
    async function sendOtp() {
        if (busy || seconds > 0) return;
        setBusy(true); setError(''); setFieldErrors({}); setMessage('');
        try {
            const result = await api('/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
            verificationAttempt.current = null;
            setSent(true); setResetToken(''); setMessage(result.message); setResendAt(Date.now() + 60000);
            if (formRef.current?.elements.otp) formRef.current.elements.otp.value = '';
        } catch (e) { showError(e); }
        finally { setBusy(false); }
    }
    async function submit(event) {
        event.preventDefault();
        if (!sent) { await sendOtp(); return; }
        if (busy) return;
        const form = new FormData(event.currentTarget);
        setBusy(true); setError(''); setFieldErrors({}); setMessage('');
        try {
            if (!resetToken) {
                verificationAttempt.current ??= crypto.randomUUID();
                const result = await verifyPasswordOtp(api, { email, otp: String(form.get('otp') ?? '').trim(), verification_id: verificationAttempt.current });
                setResetToken(result.reset_token); setMessage(result.message);
            } else {
                const result = await api('/reset-password', { method: 'POST', body: JSON.stringify({ email, reset_token: resetToken, password: form.get('password'), password_confirmation: form.get('password_confirmation') }) });
                setDone(true); setResetToken(''); setMessage(result.message);
            }
        } catch (e) { showError(e); }
        finally { setBusy(false); }
    }
    return <main className="auth-layout auth-flow auth-login"><section className="auth-panel"><div className="auth-form-wrap">
        <a className="auth-back" href="/login">Back to login</a>
        <div className="auth-heading-icon system-logo-holder"><SystemLogo /></div>
        <h2>{done ? 'Password updated' : resetToken ? 'Change your password' : sent ? 'Verify your OTP' : 'Forgot password?'}</h2>
        {!done && <p>{resetToken ? 'Your OTP is verified. Enter and confirm your new password.' : sent ? 'Enter the 6-digit OTP from your email to continue. The code expires in 10 minutes.' : 'Enter your registered email address. We will send you a 6-digit OTP.'}</p>}
        {message && <p role="status">{message}</p>}
        {error && <Notice kind="error">{error}</Notice>}
        {done ? <a className="button button-primary button-wide" href="/login">Login</a> : <form className="form-stack" ref={formRef} onSubmit={submit} onChange={clearFieldError} noValidate>
            <Field label="Registered email address" error={fieldErrors.email}><input name="email" type="email" autoComplete="email" maxLength="255" value={email} readOnly={sent} onChange={event => setEmail(event.target.value)} required /></Field>
            {sent && !resetToken && <Field label="OTP code" error={fieldErrors.otp}><input name="otp" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength="6" maxLength="6" required /></Field>}
            {resetToken && <>
                <Field label="New password" error={fieldErrors.password} hint="Use 8-72 characters." passwordToggle={false}><input name="password" type="password" autoComplete="new-password" minLength="8" maxLength="72" required /></Field>
                <Field label="Confirm new password" error={fieldErrors.password_confirmation} passwordToggle={false}><input name="password_confirmation" type="password" autoComplete="new-password" minLength="8" maxLength="72" required /></Field>
            </>}
            <button className="button button-primary button-wide" disabled={busy || (!sent && seconds > 0)}>{busy ? 'Please wait...' : resetToken ? 'Save new password' : sent ? 'Verify OTP' : 'Send OTP'}</button>
            {sent && <>
                {!resetToken && <button className="text-link" type="button" disabled={busy || seconds > 0} onClick={sendOtp}>{seconds > 0 ? `Resend OTP in ${seconds}s` : 'Resend OTP'}</button>}
                <button className="text-link" type="button" disabled={busy} onClick={() => { setSent(false); setResetToken(''); setMessage(''); setError(''); setFieldErrors({}); setResendAt(0); }}>Use a different email</button>
            </>}
        </form>}
    </div></section></main>;
}

function PasswordInput(props) {
    const [visible, setVisible] = useState(false);
    return <span className="password-control"><input {...props} type={visible ? 'text' : 'password'} /><button className="password-toggle" type="button" aria-label={visible ? 'Hide password' : 'Show password'} aria-pressed={visible} onClick={() => setVisible((value) => !value)}>{visible ? 'Hide' : 'Show'}</button></span>;
}

function Field({ label, hint, error, children, passwordToggle = true }) {
    const id = useId();
    const message = Array.isArray(error) ? error.join(' ') : error;
    const describedBy = [hint && `${id}-hint`, message && `${id}-error`].filter(Boolean).join(' ') || undefined;
    const control = React.isValidElement(children) && ['input', 'textarea', 'select'].includes(children.type)
        ? React.cloneElement(children, { id, 'aria-describedby': describedBy, 'aria-invalid': message ? true : undefined }) : children;
    return <div className="field"><label htmlFor={id}>{label}</label>{passwordToggle && control?.type === 'input' && control.props.type === 'password' ? <PasswordInput {...control.props} /> : control}{hint && <small id={`${id}-hint`}>{hint}</small>}{message && <small className="field-error" id={`${id}-error`} role="alert">{message}</small>}</div>;
}
function Notice({ children, kind = 'success' }) { return <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}><span className="notice-symbol" aria-hidden="true">{kind === 'error' ? '!' : '✓'}</span><span>{children}</span></div>; }
function Loading() { return <div className="loading-state" role="status"><span className="loading-spinner" aria-hidden="true" />Loading your information…</div>; }

function DialogAccessibility() {
    useEffect(() => {
        const selector = '.modal-panel, .confirmation-dialog, .admin-resident-modal, .document-editor-window';
        let active = null;
        let previous = null;
        const originalOverflow = document.body.style.overflow;
        function sync() {
            const dialogs = [...document.querySelectorAll(selector)];
            const next = dialogs.at(-1) ?? null;
            if (next === active) return;
            if (!next) {
                active = null;
                document.body.style.overflow = originalOverflow;
                if (previous?.isConnected) previous.focus();
                previous = null;
                return;
            }
            if (!active) previous = document.activeElement;
            active = next;
            next.setAttribute('role', next.getAttribute('role') || 'dialog');
            next.setAttribute('aria-modal', 'true');
            if (!next.hasAttribute('aria-label') && !next.hasAttribute('aria-labelledby')) next.setAttribute('aria-label', next.querySelector('h2')?.textContent || 'Details');
            next.setAttribute('tabindex', '-1');
            document.body.style.overflow = 'hidden';
            (next.querySelector('[autofocus], button, input:not([type=hidden]), select, textarea, a[href]') || next).focus();
        }
        function trap(event) {
            if (!active || event.key !== 'Tab') return;
            const items = [...active.querySelectorAll('a[href], button, input, select, textarea, [tabindex="0"]')].filter((element) => !element.disabled && element.getClientRects().length);
            const first = items[0], last = items.at(-1);
            if (!first) { event.preventDefault(); active.focus(); return; }
            if (event.shiftKey && (document.activeElement === first || document.activeElement === active)) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && (document.activeElement === last || !active.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
        }
        const observer = new MutationObserver(sync);
        observer.observe(document.body, { childList: true, subtree: true });
        document.addEventListener('keydown', trap);
        sync();
        return () => { observer.disconnect(); document.removeEventListener('keydown', trap); document.body.style.overflow = originalOverflow; };
    }, []);
    return null;
}
function Button({ children, onClick, kind = '', type = 'button', disabled = false }) { return <button type={type} className={`button ${kind}`} onClick={onClick} disabled={disabled}>{children}</button>; }
function FlowMessage({ title, message, onClose, className = '' }) {
    const connection = connectionFeedback(message);
    if (connection) { title = connection.title; message = connection.message; }
    const titleId = useId();
    const messageId = useId();
    return createPortal(<div className="confirmation-backdrop"><section className={`confirmation-dialog ${className}`} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={message !== title ? messageId : undefined}><h2 id={titleId}>{title}</h2>{message !== title && <p id={messageId}>{message}</p>}<div className="confirm-actions"><Button kind="button-primary" onClick={onClose}>OK</Button></div></section></div>, document.body);
}
function Status({ children }) { return <span className={`status status-${String(children).toLowerCase().replaceAll(' ', '-')}`}>{children}</span>; }
function Empty({ children }) { return <div className="empty-state"><span className="empty-mark">—</span><p>{children}</p></div>; }

const residentNav = [
    ['/dashboard', 'Dashboard', '01'], ['/request-document', 'Request Document', '02'], ['/request-history', 'Request History', '03'], ['/notifications', 'Notifications', '04'], ['/profile', 'My Profile', '05'], ['/settings', 'Settings', '06'],
];
const adminNav = [
    ['/admin', 'Overview', '01'], ['/admin/requests', 'Document requests', '02'], ['/admin/residents', 'Residents', '03'], ['/admin/documents', 'Documents', '04'], ['/admin/notifications', 'Notifications', '05'], ['/admin/reports', 'Reports', '06'], ['/admin/settings', 'Settings', '07'],
];

function Shell({ user, admin = false, children }) {
    const confirm = useConfirm();
    const [logoutMessage, setLogoutMessage] = useState('');
    const [unreadCount, setUnreadCount] = useState(0);
    const [unreadRequests, setUnreadRequests] = useState(0);
    useEffect(() => {
        let active = true;
        let sequence = 0;
        async function refreshUnread() {
            if (document.hidden) return;
            const request = ++sequence;
            try {
                const result = await api(admin ? '/admin/navigation-counts' : '/notifications/unread-count');
                if (active && request === sequence) { setUnreadCount(admin ? result.notifications : result.count); setUnreadRequests(admin ? result.requests : 0); }
            } catch { /* Keep the last known count until the next refresh. */ }
        }
        refreshUnread();
        const timer = window.setInterval(refreshUnread, 30000);
        window.addEventListener('focus', refreshUnread);
        window.addEventListener('notifications-updated', refreshUnread);
        document.addEventListener('visibilitychange', refreshUnread);
        return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refreshUnread); window.removeEventListener('notifications-updated', refreshUnread); document.removeEventListener('visibilitychange', refreshUnread); };
    }, [admin, user.id]);
    function badgeCount(href) {
        if (href.includes('notification')) return unreadCount;
        if (admin && href === '/admin/requests') return unreadRequests;
        return 0;
    }
    const links = admin ? adminNav : residentNav;
    const current = window.location.pathname;
    const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 720 && window.localStorage.getItem('ebaryo-sidebar-hidden') !== 'true');
    const title = links.find(([href]) => href === current)?.[1] ?? (admin ? 'Admin workspace' : 'Resident services');
    function toggleSidebar() {
        setSidebarOpen((open) => {
            if (window.innerWidth > 720) window.localStorage.setItem('ebaryo-sidebar-hidden', open ? 'true' : 'false');
            return !open;
        });
    }
    useEffect(() => {
        document.title = `${title} | eBaryo`;
        function escape(event) { if (event.key === 'Escape' && window.innerWidth <= 720) setSidebarOpen(false); }
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [title]);
    async function logout() {
        if (!await confirm({ title: admin ? 'Sign out?' : 'Logout', message: 'Are you sure you want to log out?', confirmLabel: admin ? 'Sign out' : 'Yes', cancelLabel: admin ? 'Cancel' : 'No', danger: true })) return;
        try { await api('/logout', { method: 'POST' }); setLogoutMessage('Logout Success'); }
        catch (e) { setLogoutMessage(e.message); }
    }
    return <div className={`shell collapsible-shell ${sidebarOpen ? '' : 'sidebar-hidden'}`}>
        <a className="skip-link" href="#main-content">Skip to content</a>
        {sidebarOpen && <button className="navigation-backdrop" type="button" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />}
        <aside className="sidebar" id="main-sidebar">
            <div className="sidebar-brand-row"><div className="brand brand-side"><span className="brand-mark system-logo-holder"><SystemLogo /></span><span>eBaryo</span></div><button className="sidebar-toggle sidebar-toggle-inside" type="button" onClick={toggleSidebar} aria-label={sidebarOpen ? 'Collapse navigation' : 'Expand navigation'} aria-controls="sidebar-links" aria-expanded={sidebarOpen} title={sidebarOpen ? 'Collapse navigation' : 'Expand navigation'}><span className="burger-icon" aria-hidden="true"><i /><i /><i /></span></button></div>
            <div className="side-label">{admin ? 'ADMINISTRATION' : 'RESIDENT PORTAL'}</div>
            <nav className="side-nav" id="sidebar-links" aria-label={admin ? 'Administration' : 'Resident services'}>{links.map(([href, label, number]) => <a key={href} className={`${current === href ? 'active' : ''} ${badgeCount(href) > 0 ? 'has-unread' : ''}`} aria-current={current === href ? 'page' : undefined} href={href} title={sidebarOpen ? undefined : `${label}${badgeCount(href) > 0 ? ` (${badgeCount(href)} unread)` : ''}`} aria-label={`${label}${badgeCount(href) > 0 ? `, ${badgeCount(href)} unread items` : ''}`}><Icon name={href.includes('reports') ? 'reports' : href.includes('history') ? 'history' : href.includes('notification') ? 'bell' : href.includes('profile') || href.includes('resident') ? 'profile' : href.includes('settings') ? 'settings' : href.includes('document') || href.includes('requests') ? 'document' : 'dashboard'} /><span>{label}</span>{badgeCount(href) > 0 && <b className="nav-unread-badge" aria-hidden="true">{badgeCount(href) > 99 ? '99+' : badgeCount(href)}</b>}<span className="nav-arrow">↗</span></a>)}</nav>
            <div className="sidebar-bottom"><div className="user-chip" title={user.name}><SidebarAvatar key={user.profile_photo_url ?? 'no-photo'} user={user} /><span className="sidebar-user-details"><b>{user.name}</b><small>{admin ? 'Barangay admin' : 'Resident account'}</small></span></div><button type="button" className="logout-button" onClick={logout} title={sidebarOpen ? undefined : 'Logout'} aria-label="Logout"><Icon name="logout" /><span>Logout</span></button></div>
        </aside>
        <main className="main-area"><header className="topbar"><div className="topbar-title"><div>{admin && <p className="eyebrow">ADMIN CONSOLE</p>}<h1>{title}</h1></div></div>{admin && <div className="topbar-profile topbar-profile-static"><span className="topbar-profile-avatar">{user.profile_photo_url ? <img src={user.profile_photo_url} alt="" /> : user.name?.slice(0, 1).toUpperCase()}</span><span className="topbar-profile-copy"><b>{user.name}</b><small>Barangay admin</small></span></div>}</header><div className="page-content" id="main-content" tabIndex="-1">{children}</div>{admin && <footer className="page-footer"><span>eBaryo · Document Request System</span><span>Barangay Hall · Victoria, Oriental Mindoro</span></footer>}</main>
        {logoutMessage && <FlowMessage title={logoutMessage} message={logoutMessage} onClose={() => { if (logoutMessage === 'Logout Success') window.location.assign(admin ? '/login' : '/'); else setLogoutMessage(''); }} />}
    </div>;
}

function SidebarAvatar({ user }) {
    const [failed, setFailed] = useState(false);
    return <span className="avatar">{user.profile_photo_url && !failed ? <img src={user.profile_photo_url} alt="" onError={() => setFailed(true)} /> : user.name?.slice(0, 1).toUpperCase()}</span>;
}

function ResidentShell({ user, onUserChange }) {
    const path = window.location.pathname;
    let page;
    if (path === '/request-document') page = <RequestDocument />;
    else if (path === '/request-history') page = <RequestHistory />;
    else if (path === '/notifications') page = <ResidentNotifications />;
    else if (path === '/profile') page = <Profile onSaved={profile => onUserChange(current => ({ ...current, ...profile }))} />;
    else if (path === '/settings') page = <ResidentSettings />;
    else page = <ResidentDashboard user={user} />;
    return <Shell user={user}>{page}</Shell>;
}

function ResidentDashboard({ user }) {
    const { data, error, loading } = useLoad('/dashboard', 30000);
    const today = new Date();
    const metrics = [['Total requests', data?.total_requests, 'document', 'Your submitted document requests'], ['Unread notifications', data?.unread_notifications, 'bell', 'Updates waiting to be read']];
    return <div className="overview-page">
        <section className="overview-welcome"><div className="overview-welcome-copy"><span className="overview-kicker">YOUR RESIDENT WORKSPACE</span><h2>Welcome back, {user?.name || 'Resident'}.</h2><p>Welcome to eBaryo, your connection to barangay services. Keep track of your document requests and stay informed about updates from your barangay office.</p></div><div className="overview-date"><Icon name="building" /><time dateTime={today.toLocaleDateString('en-CA')}><span>{today.toLocaleDateString('en-PH', { weekday: 'long' })}</span><strong>{today.toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' })}</strong></time></div></section>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="overview-section-heading"><h3>Your activity at a glance</h3><span>Resident summary</span></div>
        <section className="overview-metrics" aria-label="Resident summary">{metrics.map(([label, count, icon, hint]) => <article className="overview-metric" key={label}><div className="overview-metric-top"><span>{label}</span><span className="overview-metric-icon"><Icon name={icon} /></span></div><strong>{loading || count == null ? '—' : Number(count).toLocaleString()}</strong><small>{hint}</small></article>)}</section>
        <SystemInformation />
    </div>;
}
function RequestRow({ record, onClick }) {
    const Element = onClick ? 'button' : 'a';
    const destination = window.location.pathname.startsWith('/admin') ? `/admin/requests?request=${record.id}` : '/request-history';
    return <Element className="request-row" {...(onClick ? { onClick, type: 'button' } : { href: destination })}><span className="request-id">{record.tracking_number}</span><span className="request-title">{record.document_snapshot?.name}</span><span className="request-date">{new Date(record.submitted_at).toLocaleDateString()}</span><Status>{record.status}</Status><span className="row-arrow">↗</span></Element>;
}

function TemplatePagePreview({ documentId, title, thumbnail = false, upload = null }) {
    const host = useRef(null);
    const [visible, setVisible] = useState(!thumbnail);
    const [content, setContent] = useState('');
    const [problem, setProblem] = useState('');
    const [size, setSize] = useState({ width: 816, height: 1056 });
    const [available, setAvailable] = useState({ width: 0, height: 300 });
    useEffect(() => {
        if (!thumbnail) return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
        }, { rootMargin: '120px' });
        observer.observe(host.current);
        return () => observer.disconnect();
    }, [thumbnail]);
    useEffect(() => {
        if (!visible) return;
        let active = true;
        const controller = new AbortController();
        const source = upload ? (async () => {
            const response = await networkFetch('/api/uploads/' + upload.id + '?preview=1', { credentials: 'same-origin', signal: controller.signal, headers: { Accept: 'application/json' } });
            if (!response.ok) {
                const error = await response.json().catch(() => null);
                throw new Error(error?.message || 'Unable to preview this attachment. You can download the original instead.');
            }
            const isDocx = response.headers.get('Content-Type')?.includes('wordprocessingml.document') || /\.docx$/i.test(upload.original_name);
            return { content: isDocx ? await renderWordTemplate(await response.blob(), { allowHyperlinks: true }) : await response.text() };
        })() : api('/documents/' + documentId + '/template?preview=1', { signal: controller.signal });
        source.then(async preview => {
            let html = preview.content;
            if (preview.word_template_url) {
                const response = await networkFetch(preview.word_template_url, { credentials: 'same-origin', signal: controller.signal });
                if (!response.ok) throw new Error('Unable to load this document template.');
                html = await renderWordTemplate(await response.blob());
            }
            const parsed = new DOMParser().parseFromString(html, 'text/html');
            const policy = parsed.createElement('meta');
            policy.httpEquiv = 'Content-Security-Policy';
            policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
            parsed.head.prepend(policy);
            if (active) setContent(parsed.documentElement.outerHTML);
        }).catch(error => { if (active) setProblem(error.message); });
        return () => { active = false; controller.abort(); };
    }, [documentId, upload?.id, visible]);
    useEffect(() => {
        const element = host.current;
        const observer = new ResizeObserver(() => setAvailable({ width: element.clientWidth, height: element.clientHeight }));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    async function measure(event) {
        const frame = event.currentTarget;
        const doc = frame.contentDocument;
        if (!doc) return;
        await Promise.all([doc.fonts.ready, ...[...doc.images].map(image => image.decode().catch(() => {}))]);
        if (!frame.isConnected) return;
        const page = doc.querySelector('section.word-page, .certificate');
        const width = page?.getBoundingClientRect().width || 816;
        const height = thumbnail && page ? page.getBoundingClientRect().height : Math.max(page?.getBoundingClientRect().height || 1056, doc.body.scrollHeight);
        setSize({ width: Math.ceil(width), height: Math.ceil(height) });
    }
    const scale = available.width ? Math.min(1, available.width / size.width, thumbnail ? available.height / size.height : 1) : 0;
    return <div ref={host} className={'template-page-preview' + (thumbnail ? ' is-thumbnail' : '')} style={thumbnail ? undefined : { height: Math.ceil(size.height * scale) || 300 }}>
        {problem ? <p role="status">{problem}</p> : !content ? <span className="template-preview-loading">Loading template...</span> : <iframe title={title} srcDoc={content} sandbox="allow-same-origin" tabIndex={thumbnail ? -1 : undefined} onLoad={measure} style={{ width: size.width, height: size.height, transform: 'translateX(-50%) scale(' + scale + ')' }} />}
    </div>;
}

function DocumentTemplateThumbnail({ document, onOpen }) {
    return <button type="button" className="document-template-thumbnail" aria-label={'View ' + document.name + ' template and request details'} onClick={onOpen}>{document.templates_exists ? <><TemplatePagePreview documentId={document.id} title={document.name + ' template thumbnail'} thumbnail /><span className="document-thumbnail-caption">View template</span></> : <span className="document-template-placeholder"><Icon name="document" /><span>Template not yet available</span></span>}</button>;
}
function RequirementAttachments({ uploads = [] }) {
    const [selected, setSelected] = useState(null);
    return <><div className="upload-list">{uploads.map(upload => <button type="button" className="requirement-attachment-link" key={upload.id} onClick={() => setSelected(upload)} aria-label={'Preview ' + upload.original_name}><span>{upload.requirement_name}</span><b>{upload.original_name}</b><span>Preview</span></button>)}{!uploads.length && <p className="muted">No files attached.</p>}</div>{selected && <RequirementPreview key={selected.id} upload={selected} close={() => setSelected(null)} />}</>;
}

function RequirementPreview({ upload, close }) {
    const closeButton = useRef(null);
    const [imageError, setImageError] = useState(false);
    const titleId = useId();
    useEffect(() => {
        const previousFocus = document.activeElement;
        closeButton.current?.focus();
        const keyDown = event => {
            if (event.key === 'Escape') { event.stopImmediatePropagation(); event.preventDefault(); close(); }
        };
        document.addEventListener('keydown', keyDown, true);
        return () => { document.removeEventListener('keydown', keyDown, true); if (previousFocus?.isConnected) previousFocus.focus(); };
    }, []);
    const image = upload.mime_type?.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(upload.original_name);
    return createPortal(<div className="requirement-preview-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
        <section className="requirement-preview-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
            <header className="requirement-preview-header"><div><p className="eyebrow">REQUIREMENT PREVIEW</p><h2 id={titleId}>{upload.original_name}</h2><small>{upload.requirement_name}</small></div><button ref={closeButton} type="button" className="icon-button" onClick={close} aria-label="Close requirement preview">&times;</button></header>
            <div className="requirement-preview-content">{image ? imageError ? <p role="status">Unable to load this image. You can download the original instead.</p> : <img src={'/api/uploads/' + upload.id + '?preview=1'} alt={upload.original_name} onError={() => setImageError(true)} /> : <TemplatePagePreview upload={upload} title={upload.original_name + ' preview'} />}</div>
            <footer className="requirement-preview-footer"><a className="button button-outline" href={'/api/uploads/' + upload.id}>Download original</a><Button type="button" kind="button-primary" onClick={close}>Close preview</Button></footer>
        </section>
    </div>, document.body);
}

function RequestDocument() {
    const [search, setSearch] = useState('');
    const { data: documents, error, loading } = useLoad('/documents');
    const query = search.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    const matchingDocuments = (documents ?? []).filter(document => document.name.replace(/\s+/g, ' ').toLocaleLowerCase().includes(query));
    const [selected, setSelected] = useState(null);
    const [purpose, setPurpose] = useState('');
    const [additional, setAdditional] = useState('');
    const [review, setReview] = useState(false);
    const [busy, setBusy] = useState(false);
    const [dialog, setDialog] = useState(null);
    const [requirementFiles, setRequirementFiles] = useState({});
    const submitting = useRef(false);
    const requirements = selected?.requirements?.length ? selected.requirements : ['Supporting documents'];
    const uploadGroups = [requirements.length === 1 ? requirements[0] : 'Supporting documents'];
    function chooseFiles(index, event) {
        const chosen = [...event.target.files];
        event.target.value = '';
        if (chosen.some(file => !/\.(docx?|jpe?g|png|webp)$/i.test(file.name) || file.size > 2 * 1024 * 1024)) {
            setDialog({ title: 'Invalid attachment', message: 'Choose Word (.doc/.docx), JPG, PNG or WebP files, up to 2 MB each.' }); return;
        }
        const files = [...(requirementFiles[index] ?? [])];
        chosen.forEach(file => { if (!files.some(existing => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) files.push(file); });
        const next = { ...requirementFiles, [index]: files };
        const all = Object.values(next).flat();
        if (all.length > 5 || all.reduce((sum, file) => sum + file.size, 0) > 6 * 1024 * 1024) {
            setDialog({ title: 'Attachment limit', message: 'Upload up to 5 files per request, with a combined size of 6 MB or less.' }); return;
        }
        setRequirementFiles(next);
    }
    function reviewRequest(event) {
        event.preventDefault();
        if (!purpose.trim() || !additional.trim()) { setDialog({ title: 'Invalid Input', message: 'Enter a purpose and additional information.' }); return; }
        setReview(true);
    }
    async function submit() {
        if (submitting.current) return;
        submitting.current = true;
        setBusy(true);
        try {
            const body = new FormData();
            body.append('document_id', selected.id);
            body.append('purpose', purpose.trim());
            body.append('additional_information[note]', additional.trim());
            Object.entries(requirementFiles).forEach(([index, files]) => files.forEach(file => body.append('requirements[' + index + '][]', file)));
            await api('/requests', { method: 'POST', body });
            setDialog({ title: 'Request Submitted', message: 'Request Submitted', submitted: true });
        } catch (e) { setDialog({ title: 'Invalid Input', message: e.message }); }
        finally { submitting.current = false; setBusy(false); }
    }
    function closeDialog() {
        if (dialog?.submitted) { setSelected(null); setReview(false); setPurpose(''); setAdditional(''); setRequirementFiles({}); }
        setDialog(null);
    }
    return <>
        {error && <Notice kind="error">{error}</Notice>}
        {!selected && <><div className="section-heading"><h2>Available Documents</h2></div>
            <form className="toolbar" role="search" aria-label="Search documents" onSubmit={event => { event.preventDefault(); setSearch(search.trim()); }}><Field label="Search Document"><input type="search" name="search" placeholder="Enter a document name" value={search} onChange={event => setSearch(event.target.value)} /></Field><Button type="submit" kind="button-primary">Search</Button>{search && <Button type="button" kind="button-outline" onClick={() => setSearch('')}>Clear</Button>}</form>
            {!loading && !error && <p className="muted" role="status">{matchingDocuments.length} document{matchingDocuments.length === 1 ? '' : 's'} found{query ? ` for “${search.trim()}”` : ''}.</p>}
            {loading ? <Loading /> : matchingDocuments.length ? <div className="document-grid">{matchingDocuments.map(document => <article className="document-item document-template-card" key={document.id}><DocumentTemplateThumbnail document={document} onOpen={() => { setSelected(document); setPurpose(''); setAdditional(''); setRequirementFiles({}); }} /><h3>{document.name}</h3><Button kind="button-outline" onClick={() => { setSelected(document); setPurpose(''); setAdditional(''); setRequirementFiles({}); }}>View and Request Document<Icon name="arrow" /></Button></article>)}</div> : !error && <Empty>{query ? 'No documents match your search. Try another name or clear the search.' : 'No available documents.'}</Empty>}
        </>}
        {selected && <section className="form-panel">
            <div className="resident-document-header"><h2>{selected.name}</h2><button type="button" className="button button-outline" aria-label="Close document details" disabled={busy} onClick={() => { setSelected(null); setReview(false); setPurpose(''); setAdditional(''); setRequirementFiles({}); }}>Close <span aria-hidden="true">&times;</span></button></div><section className="resident-template-preview"><h3>Document template</h3>{selected.templates_exists ? <TemplatePagePreview documentId={selected.id} title={selected.name + ' template preview'} /> : <div className="template-page-preview resident-template-empty" role="status"><Icon name="document" /><strong>{selected.name}</strong><span>Template not yet available</span><p>The barangay has not added a template for this document yet.</p></div>}{selected.word_template_exists && <a className="text-link" href={`/api/documents/${selected.id}/template?download=1`}>Download Word template</a>}</section>
            {!review ? <><p>{selected.description}</p><p>Fee: PHP {Number(selected.fee).toFixed(2)}</p><form className="form-stack" noValidate onSubmit={reviewRequest}><Field label="Purpose"><input name="purpose" value={purpose} maxLength="500" onChange={event => setPurpose(event.target.value)} required /></Field><Field label="Additional information"><textarea name="additional_information[note]" value={additional} maxLength="1000" onChange={event => setAdditional(event.target.value)} required /></Field><section className="requirement-upload-section" aria-labelledby="request-requirements-title"><h3 id="request-requirements-title">Requirements</h3><p className="muted">Upload all your requirements using the file picker below.</p>{requirements.length > 1 && <ul className="document-requirements-list">{requirements.map((requirement, index) => <li key={index}>{requirement}</li>)}</ul>}{uploadGroups.map((requirement, index) => <div className={'requirement-upload-group' + (requirements.length === 1 ? ' requirement-upload-single' : '')} key={index}><Field label={requirement}><input type="file" name={'requirements[' + index + '][]'} accept=".doc,.docx,.jpg,.jpeg,.png,.webp" multiple onChange={event => chooseFiles(index, event)} /></Field>{!!requirementFiles[index]?.length && <ul className="requirement-file-list">{requirementFiles[index].map((file, fileIndex) => <li key={fileIndex}><span>{file.name} <small>({(file.size / 1024).toFixed(0)} KB)</small></span><button type="button" className="button button-outline" aria-label={'Remove ' + file.name} onClick={() => setRequirementFiles(previous => ({ ...previous, [index]: previous[index].filter((_, position) => position !== fileIndex) }))}>Remove</button></li>)}</ul>}</div>)}<div className="muted"><p><strong>Accepted files and upload limits</strong></p><ul><li>Word (.doc, .docx) or images (.jpg, .jpeg, .png, .webp)</li><li>Up to 5 files per request</li><li>Up to 2 MB per file and 6 MB for all files combined</li></ul><p>You can select multiple files or add them one at a time.</p></div></section><Button type="submit" kind="button-primary">Review Request Summary</Button></form></> : <div className="request-summary"><h3>Request Summary</h3><dl><dt>Document</dt><dd>{selected.name}</dd><dt>Purpose</dt><dd>{purpose}</dd><dt>Additional information</dt><dd>{additional}</dd><dt>Fee</dt><dd>PHP {Number(selected.fee).toFixed(2)}</dd></dl><section className="requirement-upload-section"><h3>Attached requirements</h3>{Object.values(requirementFiles).flat().length ? uploadGroups.map((requirement, index) => !!requirementFiles[index]?.length && <div key={index}><b>{requirement}</b><ul>{requirementFiles[index].map((file, fileIndex) => <li key={fileIndex}>{file.name}</li>)}</ul></div>) : <p className="muted">No files attached.</p>}</section><div className="resident-flow-actions"><Button kind="button-outline" onClick={() => setReview(false)} disabled={busy}>Go Back and Edit</Button><Button kind="button-primary" onClick={submit} disabled={busy}>{busy ? 'Submitting...' : 'Submit Request'}</Button></div></div>}
        </section>}
        {dialog && <FlowMessage {...dialog} onClose={closeDialog} />}
    </>;
}

function RequestHistory() {
    const confirm = useConfirm();
    const [page, setPage] = useState(1);
    const { data, error, loading, refresh } = useLoad(`/requests?page=${page}`, 15000);
    const [selected, setSelected] = useState(null);
    const [cancelReason, setCancelReason] = useState('');
    const [customReason, setCustomReason] = useState('');
    const [problem, setProblem] = useState('');
    const [notice, setNotice] = useState('');
    const records = data?.data ?? [];
    useEffect(() => {
        setSelected(current => current ? data?.data?.find(record => record.id === current.id) ?? current : null);
    }, [data]);
    async function cancelRequest(record) {
        const reason = cancelReason === 'Other' ? customReason : cancelReason;
        if (!reason.trim()) { setProblem('Select a reason or enter a custom reason.'); return; }
        if (!await confirm({ title: 'Cancel this request?', message: `Cancel ${record.tracking_number}? This action cannot be undone.`, confirmLabel: 'Cancel request', danger: true })) return;
        try { await api(`/requests/${record.id}/cancel`, { method: 'PATCH', body: JSON.stringify({ reason_type: cancelReason, custom_reason: cancelReason === 'Other' ? customReason : null }) }); setNotice('Request cancelled.'); setSelected(null); setCancelReason(''); setCustomReason(''); refresh(); }
        catch (e) { setProblem(e.message); }
    }
    return <>
        <div className="section-heading"><div><p className="eyebrow">ALL SUBMISSIONS</p><h2>Request history</h2></div><span className="count-note">{data?.total ?? 0} requests</span></div>
        {notice && <Notice>{notice}</Notice>}{problem && <Notice kind="error">{problem}</Notice>}{error && <Notice kind="error">{error}</Notice>}
        {loading && !data ? <Loading /> : records.length ? <div className="data-list">{records.map((record) => <RequestRow key={record.id} record={record} onClick={() => { setSelected(record); setProblem(''); }} />)}</div> : <Empty>No requests yet. Your submitted documents will appear here.</Empty>}
        <Pagination data={data} page={page} onChange={setPage} />
        <p className="muted">Status updates refresh automatically while this page is open. Printed documents are signed and released at the barangay office.</p>
        {selected && <div className="modal-backdrop" onClick={() => setSelected(null)}><section className="modal-panel" onClick={(e) => e.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">REQUEST DETAILS</p><h2>{selected.tracking_number}</h2></div><button className="icon-button" onClick={() => setSelected(null)} aria-label="Close">×</button></div><div className="detail-grid"><span>Document<b>{selected.document_snapshot?.name}</b></span><span>Purpose<b>{selected.purpose}</b></span><span>Fee<b>₱{Number(selected.fee).toFixed(2)}</b></span><span>Payment<b>{selected.payment_status}</b></span><span>Submitted<b>{new Date(selected.submitted_at).toLocaleString()}</b></span><span>Status<b><Status>{selected.status}</Status></b></span></div>
            {selected.rejection_reason && <Notice kind="error">Reason: {selected.rejection_reason}</Notice>}{selected.cancellation_reason && <Notice kind="error">Cancellation reason: {selected.cancellation_reason}</Notice>}{selected.correction_instruction && <Notice>Correction requested: {selected.correction_instruction}</Notice>}
            <h3 className="subheading">Submitted requirements</h3><RequirementAttachments uploads={selected.uploads} /><h3 className="subheading">Timeline</h3><div className="timeline">{(selected.timeline ?? []).map((item) => <div className="timeline-item" key={item.id}><i /><div><b>{item.status}</b><small>{new Date(item.created_at).toLocaleString()}</small>{item.note && <p>{item.note}</p>}</div></div>)}</div>
        </section></div>}
    </>;
}

function CorrectionForm({ record, onDone }) {
    const confirm = useConfirm();
    const [purpose, setPurpose] = useState(record.purpose);
    const [problem, setProblem] = useState('');
    async function submit(event) {
        event.preventDefault(); const form = new FormData(event.currentTarget); if ((record.correction_fields ?? []).includes('purpose')) form.set('purpose', purpose); else form.delete('purpose');
        if (!await confirm({ title: 'Resubmit corrected request?', message: `Send your corrections for ${record.tracking_number} to the Barangay Admin?`, confirmLabel: 'Resubmit request' })) return;
        try { await api(`/requests/${record.id}/resubmit`, { method: 'POST', body: form }); onDone(); } catch (e) { setProblem(e.message); }
    }
    return <form className="form-stack correction-form" onSubmit={submit}><h3 className="subheading">Make corrections</h3><p>{record.correction_instruction}</p>{(record.correction_fields ?? []).includes('purpose') && <Field label="Purpose"><input value={purpose} onChange={(e) => setPurpose(e.target.value)} required /></Field>}{(record.correction_fields ?? []).filter((field) => field !== 'purpose').map((field) => { const index = (record.document_snapshot?.requirements ?? []).indexOf(field); return <Field key={field} label={`Replace ${field}`}><input type="file" name={`requirements[${index}][]`} accept="image/jpeg,image/png" multiple required /></Field>; })}{problem && <Notice kind="error">{problem}</Notice>}<Button type="submit" kind="button-primary">Save corrections and resubmit</Button></form>;
}

function notificationDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return { group: 'Earlier', relative: 'Date unavailable', full: 'Date unavailable' };
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const day = date.toDateString();
    const group = day === now.toDateString() ? 'Today' : day === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
    const seconds = Math.max(0, Math.floor((now - date) / 1000));
    const relative = seconds < 60 ? 'Just now' : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : seconds < 86400 ? `${Math.floor(seconds / 3600)} hr ago` : seconds < 604800 ? `${Math.floor(seconds / 86400)} days ago` : date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
    return { group, relative, full: date.toLocaleString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) };
}

function NotificationFeed({ items, onOpen }) {
    const groups = new Map();
    for (const item of items) {
        const date = notificationDate(item.created_at);
        if (!groups.has(date.group)) groups.set(date.group, []);
        groups.get(date.group).push({ item, date });
    }
    return <div className="social-notification-feed">{[...groups].map(([group, entries]) => <section className="notification-date-group" key={group} aria-label={group}><h3>{group}</h3><div className="notification-date-items">{entries.map(({ item, date }) => {
        const unread = Boolean(onOpen && !item.read_at);
        const content = <><span className={`social-note-avatar ${item.priority === 'important' ? 'social-note-important' : ''}`} aria-hidden="true"><Icon name="bell" /></span><span className="social-note-copy"><span className="social-note-source">{onOpen ? 'Barangay office' : `To ${item.resident?.name ?? 'Resident'}`}{item.priority === 'important' && <span className="social-note-priority">Important</span>}</span><strong>{item.title}</strong><span className="social-note-message">{item.message}</span><span className="social-note-date"><span>{date.relative}</span><span aria-hidden="true">·</span><time dateTime={item.created_at} title={date.full}>{date.full}</time></span>{item.documents?.length > 0 && onOpen && <span className="social-note-attachment">{item.documents.length} attachment{item.documents.length > 1 ? 's' : ''}</span>}</span>{unread && <span className="social-note-unread" aria-label="Unread" />}</>;
        return <article className={`social-note ${unread ? 'is-unread' : ''}`} key={item.id}>{onOpen ? <button type="button" className="social-note-body" onClick={() => onOpen(item)} aria-label={`${unread ? 'Unread: ' : ''}${item.title}. ${date.full}`}>{content}</button> : <><div className="social-note-body">{content}</div>{item.documents?.length > 0 && <div className="social-note-files">{item.documents.map(file => <a key={file.url} href={file.url}>{file.name}</a>)}</div>}</>}</article>;
    })}</div></section>)}</div>;
}

function NotificationDetail({ notification, onClose }) {
    const titleId = useId();
    useEffect(() => {
        function closeOnEscape(event) {
            if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        }
        document.addEventListener('keydown', closeOnEscape);
        return () => document.removeEventListener('keydown', closeOnEscape);
    }, [onClose]);

    return createPortal(<div className="confirmation-backdrop notification-detail-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        <section className="confirmation-dialog notification-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
            <header className="notification-dialog-header">
                <span className="notification-dialog-icon" aria-hidden="true"><Icon name="bell" /></span>
                <div><p className="eyebrow">NOTIFICATION</p><h2 id={titleId}>{notification.title}</h2></div>
                <button type="button" className="notification-dialog-close" aria-label="Close notification" onClick={onClose}>&times;</button>
            </header>
            <div className="notification-dialog-content">
                <div className="notification-dialog-meta"><time dateTime={notification.created_at}>{notificationDate(notification.created_at).full}</time>{notification.priority === 'important' && <span className="social-note-priority">Important</span>}</div>
                <p className="notification-dialog-message">{notification.message}</p>
                {notification.documents?.length > 0 && <section className="notification-dialog-attachments" aria-label="Attachments"><h3>Attachments</h3>{notification.documents.map(file => <a key={file.url} href={file.url}><Icon name="document" /><span>{file.name}</span></a>)}</section>}
            </div>
            <footer className="notification-dialog-footer"><Button kind="button-primary" onClick={onClose}>Close</Button></footer>
        </section>
    </div>, document.body);
}

function ResidentNotifications({ title = 'Notifications', subtitle = 'Stay updated on your requests and barangay announcements.' }) {
    const [page, setPage] = useState(1);
    const [filter, setFilter] = useState('all');
    const { data, error, loading, refresh } = useLoad(`/notifications?page=${page}${filter === 'unread' ? '&unread=1' : ''}`, 15000);
    const [selected, setSelected] = useState(null);
    const [problem, setProblem] = useState('');
    const [busy, setBusy] = useState(false);
    async function openNotification(note) {
        try {
            if (!note.read_at) await api('/notifications/' + note.id + '/read', { method: 'PATCH' });
            setSelected(note); refresh();
        } catch (e) { setProblem(e.message); }
    }
    async function markAllRead() {
        setBusy(true);
        try { await api('/notifications/read-all', { method: 'PATCH' }); refresh(); }
        catch (e) { setProblem(e.message); }
        finally { setBusy(false); }
    }
    return <section className="notifications-inbox"><div className="social-notifications-heading"><div><h2>{title}</h2><p>{subtitle}</p></div><Button kind="button-outline" onClick={markAllRead} disabled={busy}>{busy ? 'Marking as read…' : 'Mark all as read'}</Button></div>
        <div className="notification-filter-bar" role="group" aria-label="Filter notifications">{['all', 'unread'].map(value => <button type="button" key={value} aria-pressed={filter === value} className={filter === value ? 'is-active' : ''} onClick={() => { setFilter(value); setPage(1); }}>{value === 'all' ? 'All' : 'Unread'}</button>)}</div>
        {(error || problem) && <Notice kind="error">{error || problem}</Notice>}
        {loading ? <Loading /> : data?.data?.length ? <NotificationFeed items={data.data} onOpen={openNotification} /> : !error && <div className="social-note-empty"><Icon name="bell" /><h3>{filter === 'unread' ? "You're all caught up" : 'No notifications yet'}</h3><p>{filter === 'unread' ? 'You have no unread notifications.' : 'Updates from your barangay will appear here.'}</p></div>}
        <Pagination data={data} page={page} onChange={setPage} />
        {selected && <NotificationDetail notification={selected} onClose={() => setSelected(null)} />}
    </section>;
}
function Profile({ onSaved }) {
    const { data: profile, loading, error: loadError, refresh } = useLoad('/profile');
    const [photoPreview, setPhotoPreview] = useState('');
    const [photoFailed, setPhotoFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [dialog, setDialog] = useState(null);
    useEffect(() => () => { if (photoPreview) URL.revokeObjectURL(photoPreview); }, [photoPreview]);
    useEffect(() => setPhotoFailed(false), [photoPreview, profile?.profile_photo_url]);
    function choosePhoto(event) {
        const photo = event.target.files?.[0];
        if (photo && (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type) || photo.size > 2 * 1024 * 1024)) {
            event.target.value = '';
            setPhotoPreview('');
            setDialog({ title: 'Invalid profile picture', message: 'Choose a JPG, PNG or WebP image, up to 2 MB.' });
            return;
        }
        setPhotoPreview(photo ? URL.createObjectURL(photo) : '');
    }
    async function save(event) {
        event.preventDefault();
        if (busy) return;
        const formElement = event.currentTarget;
        const form = new FormData(formElement);
        const photo = form.get('photo');
        const changes = new FormData();
        for (const field of ['name', 'phone']) {
            const value = String(form.get(field) ?? '').trim();
            if (value !== String(profile[field] ?? '').trim()) changes.append(field, value);
        }
        if (photo?.size) changes.append('photo', photo);
        if (![...changes.keys()].length) {
            setDialog({ title: 'No changes', message: 'No changes to save.' }); return;
        }
        if (changes.has('name') && !/^\p{L}[\p{L}\p{M} ]*$/u.test(changes.get('name'))) {
            setDialog({ title: 'Invalid', message: 'Full name must contain letters and spaces only.' }); return;
        }
        if (changes.has('phone') && !/^09[0-9]{9}$/.test(changes.get('phone'))) {
            setDialog({ title: 'Invalid', message: 'Contact number must be 11 digits starting with 09 (e.g. 09123456789).' }); return;
        }
        changes.append('_method', 'PATCH');
        setBusy(true);
        try { const saved = await api('/profile', { method: 'POST', body: changes }); onSaved(saved); setPhotoPreview(''); formElement.reset(); refresh(); setDialog({ title: 'Save Success', message: 'Save Success' }); }
        catch (e) { setDialog({ title: 'Invalid', message: e.message }); }
        finally { setBusy(false); }
    }
    return <>{loadError && <Notice kind="error">{loadError}</Notice>}{loading ? <Loading /> : profile && <section className="form-panel profile-panel"><h2>My Profile</h2><p className="profile-intro">Update your profile picture and contact details. Save when you are ready.</p>
        <form className="form-stack" key={profile.updated_at ?? profile.name + profile.email + profile.phone} noValidate onSubmit={save}>
            <div className="profile-picture">{(photoPreview || profile.profile_photo_url) && !photoFailed ? <img src={photoPreview || profile.profile_photo_url} alt="Profile picture" onError={() => setPhotoFailed(true)} /> : <Icon name="profile" />}</div>
            <Field label="Upload profile picture" hint="JPG, PNG or WebP. Maximum size: 2 MB."><input name="photo" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={choosePhoto} /></Field>
            <Field label="Full name"><input name="name" autoComplete="name" onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^\p{L}\p{M} ]/gu, ''); }} title="Letters and spaces only." defaultValue={profile.name} maxLength="150" required /></Field>
            <Field label="Email address" hint="Your registered Gmail address is view-only."><input name="email" type="email" autoComplete="email" value={profile.email} readOnly aria-readonly="true" /></Field>
            <Field label="Contact number"><input name="phone" type="tel" autoComplete="tel" inputMode="numeric" onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^0-9]/g, '').slice(0, 11); }} pattern="09[0-9]{9}" title="Enter 11 digits starting with 09 (e.g. 09123456789)." defaultValue={profile.phone ?? ''} maxLength="11" required /></Field>
            <Button type="submit" kind="button-primary" disabled={busy}>{busy ? 'Saving...' : 'Save'}</Button>
        </form>
    </section>}{dialog && <FlowMessage {...dialog} onClose={() => setDialog(null)} />}</>;
}

function ResidentSettings() {
    const { data: profile, error, loading } = useLoad('/profile');
    const [email, setEmail] = useState(true);
    const [inApp, setInApp] = useState(true);
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [dialog, setDialog] = useState(null);
    useEffect(() => {
        if (profile) { setEmail(profile.notification_preferences?.email ?? true); setInApp(profile.notification_preferences?.in_app ?? true); }
    }, [profile]);
    async function updatePreferences() {
        setBusy(true);
        try { await api('/notification-preferences', { method: 'PATCH', body: JSON.stringify({ preferences: { email, in_app: inApp } }) }); setDialog({ title: 'Saved Preferences', message: 'Saved Preferences' }); }
        catch (e) { setDialog({ title: 'Invalid', message: e.message }); }
        finally { setBusy(false); }
    }
    async function changePassword(event) {
        event.preventDefault();
        if (busy) return;
        const formElement = event.currentTarget;
        const form = new FormData(formElement);
        setBusy(true);
        try { await api('/password', { method: 'PUT', body: JSON.stringify(Object.fromEntries(form)) }); formElement.reset(); setDialog({ title: 'Password Saved', message: 'Password Saved' }); }
        catch (e) { setDialog({ title: 'Invalid', message: e.message }); }
        finally { setBusy(false); }
    }
    return <>{error && <Notice kind="error">{error}</Notice>}{loading ? <Loading /> : profile && <div className="settings-grid">
        <section className="settings-section"><Button kind="button-outline" onClick={() => setPasswordOpen(true)}>Change Password</Button>
            {passwordOpen && <form className="form-stack" noValidate onSubmit={changePassword}>
                <Field label="Current password" passwordToggle={false}><input name="current_password" type="password" autoComplete="current-password" required /></Field>
                <Field label="New password" passwordToggle={false}><input name="password" type="password" autoComplete="new-password" minLength="8" required /></Field>
                <Field label="Confirm password" passwordToggle={false}><input name="password_confirmation" type="password" autoComplete="new-password" minLength="8" required /></Field>
                <Button type="submit" kind="button-primary" disabled={busy}>Update Password</Button>
            </form>}
        </section>
        <section className="settings-section"><label className="toggle-row"><span>Email updates</span><input name="email_updates" type="checkbox" checked={email} disabled={busy} onChange={event => setEmail(event.target.checked)} /></label><label className="toggle-row"><span>In-app notifications</span><input name="in_app_notifications" type="checkbox" checked={inApp} disabled={busy} onChange={event => setInApp(event.target.checked)} /></label><Button onClick={updatePreferences} kind="button-primary" disabled={busy}>Save Preference</Button></section>
    </div>}{dialog && <FlowMessage {...dialog} onClose={() => setDialog(null)} />}</>;
}

function AdminShell({ user }) {
    const path = window.location.pathname;
    const views = { '/admin': <AdminDashboard user={user} />, '/admin/requests': <AdminRequests />, '/admin/residents': <AdminResidents />, '/admin/documents': <AdminDocuments />, '/admin/notifications': <AdminNotifications />, '/admin/reports': <AdminReports />, '/admin/settings': <AdminSettings user={user} /> };
    return <Shell user={user} admin>{views[path] ?? <AdminDashboard user={user} />}</Shell>;
}

function SystemInformation() {
    return <>
        <section className="overview-about" aria-labelledby="about-ebaryo"><div className="overview-about-heading"><span className="overview-about-mark system-logo-holder" aria-hidden="true"><SystemLogo decorative /></span><div><span className="overview-kicker">ABOUT THE SYSTEM</span><h3 id="about-ebaryo">Bringing barangay services closer to the community.</h3></div></div><p>eBaryo is a barangay document request system that connects residents with their barangay office. It brings registration, document requests, and status updates into one organized workspace.</p><div className="overview-info-grid">{[['profile', 'Resident verification', 'Registration details and National ID images help the admin review and verify resident accounts.'], ['document', 'Document management', 'Word templates and a document editor help prepare the documents requested by residents.'], ['bell', 'Community updates', 'Notifications keep residents informed about their requests and barangay announcements.']].map(([icon, title, description]) => <article key={title}><span className="overview-info-icon"><Icon name={icon} /></span><h4>{title}</h4><p>{description}</p></article>)}</div></section>
        <section className="overview-process" aria-labelledby="overview-process-title"><div className="overview-section-heading"><h3 id="overview-process-title">From registration to document release</h3><span>How eBaryo works</span></div><div className="overview-process-grid">{[['Register', 'Residents submit their information and National ID for review.'], ['Verify', 'The admin checks the submitted details and approves valid registrations.'], ['Request', 'Approved residents select a document and submit their request.'], ['Prepare & release', 'The admin processes the request and notifies the resident when it is ready for pickup.']].map(([title, description], index) => <article key={title}><span className="overview-step-number">0{index + 1}</span><h4>{title}</h4><p>{description}</p></article>)}</div></section>
    </>;
}

function AdminDashboard({ user }) {
    const { data, error, loading } = useLoad('/admin/dashboard');
    const today = new Date();
    const metrics = [
        ['Total requests', data?.total_requests, 'document', 'All document requests'],
        ['Pending registrations', data?.pending_registrations, 'profile', 'Awaiting your approval'],
    ];
    return <div className="overview-page">
        <section className="overview-welcome"><div className="overview-welcome-copy"><span className="overview-kicker">BARANGAY ADMINISTRATION</span><h2>Welcome back, {user?.name || 'Admin'}.</h2><p>Welcome to your barangay workspace. eBaryo helps organize resident registrations, document requests, and community updates.</p></div><div className="overview-date"><Icon name="building" /><time dateTime={today.toLocaleDateString('en-CA')}><span>{today.toLocaleDateString('en-PH', { weekday: 'long' })}</span><strong>{today.toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' })}</strong></time></div></section>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="overview-section-heading"><h3>Your barangay at a glance</h3><span>Live overview</span></div>
        <section className="overview-metrics" aria-label="Barangay summary">{metrics.map(([label, count, icon, hint]) => <article className="overview-metric" key={label}><div className="overview-metric-top"><span>{label}</span><span className="overview-metric-icon"><Icon name={icon} /></span></div><strong>{loading ? '—' : count == null ? '—' : Number(count).toLocaleString()}</strong><small>{hint}</small></article>)}</section>
        <SystemInformation />
    </div>;
}
function AdminRequests() {
    const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('search') ?? ''); const [searchInput, setSearchInput] = useState(search); const [status, setStatus] = useState(''); const [documentId, setDocumentId] = useState(''); const [paymentStatus, setPaymentStatus] = useState(''); const [date, setDate] = useState(''); const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get('request')); const [archived, setArchived] = useState(false); const [page, setPage] = useState(1); const [reload, setReload] = useState(0);
    const { data: documents } = useLoad('/admin/documents');
    const { data, error, loading } = useLoad(`/admin/requests?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}&document_id=${documentId}&payment_status=${paymentStatus}&date=${date}&archived=${archived ? 1 : 0}&page=${page}&refresh=${reload}`);
    const refresh = () => setReload((value) => value + 1);
    useEffect(() => { setPage(1); }, [search, status, documentId, paymentStatus, date, archived]);
    return <><div className="section-heading"><div><p className="eyebrow">REVIEW QUEUE</p><h2>Document requests</h2></div><span className="count-note">{data?.total ?? 0} records</span></div><form className="toolbar" onSubmit={event => { event.preventDefault(); setSearch(searchInput.trim()); }}><label className="search-box"><span>⌕</span><input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} aria-label="Search requests" placeholder="Resident name, ID or tracking number" /></label><Button type="submit" kind="button-primary">Search</Button><select aria-label="Filter by document" value={documentId} onChange={(e) => setDocumentId(e.target.value)}><option value="">All documents</option>{(documents ?? []).map((document) => <option key={document.id} value={document.id}>{document.name}</option>)}</select><select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['Pending', 'Accept', 'Reject', 'Cancel', 'Ready to Pickup', 'Paid'].map((value) => <option key={value}>{value}</option>)}</select><select aria-label="Filter by payment" value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)}><option value="">Any payment</option><option>Paid</option><option>Unpaid</option></select><select aria-label="Request files" value={archived ? "archived" : "active"} onChange={e => setArchived(e.target.value === "archived")}><option value="active">Active files</option><option value="archived">Archived files</option></select><input aria-label="Filter by date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /><Button type="button" kind="button-outline" onClick={() => { setSearchInput(''); setSearch(''); setStatus(''); setDocumentId(''); setPaymentStatus(''); setDate(''); setArchived(false); setPage(1); }}>Reset filters</Button></form>{error && <Notice kind="error">{error}</Notice>}<div className="table-wrap"><table><thead><tr><th>REQUEST</th><th>RESIDENT</th><th>DOCUMENT</th><th>SUBMITTED</th><th>STATUS</th><th>PAYMENT</th><th>FEE</th></tr></thead><tbody>{(data?.data ?? []).map((record) => <tr key={record.id} onClick={() => setSelectedId(record.id)}><td className="mono"><button type="button" className="table-link" onClick={(event) => { event.stopPropagation(); setSelectedId(record.id); }} aria-label={`Open request ${record.tracking_number}`}>{record.tracking_number}</button></td><td>{record.resident?.name}</td><td>{record.document_snapshot?.name}</td><td>{new Date(record.submitted_at).toLocaleDateString()}</td><td><Status>{record.status}</Status></td><td><Status>{record.payment_status}</Status></td><td>₱{Number(record.fee).toFixed(2)}</td></tr>)}</tbody></table>{loading && !data ? <Loading /> : !error && !data?.data?.length && <Empty>No requests found. Try changing your filters.</Empty>}</div><Pagination data={data} page={page} onChange={setPage} />{selectedId && <AdminRequestDetail key={selectedId} id={selectedId} close={() => setSelectedId(null)} refresh={refresh} />}</>;
}

function AdminRequestDetail({ id, close, refresh }) {
    const confirm = useConfirm();
    const [warningOpen, setWarningOpen] = useState(false);
    const warningRef = useRef(false);
    const statusSelect = useRef(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const closeButton = useRef(null);
    useEffect(() => {
        const previousFocus = document.activeElement;
        closeButton.current?.focus();
        const keyDown = event => { if (event.key === 'Escape' && !savingRef.current && !warningRef.current && !editorOpen) close(); };
        window.addEventListener('keydown', keyDown);
        return () => { window.removeEventListener('keydown', keyDown); if (previousFocus?.isConnected) previousFocus.focus(); };
    }, [editorOpen]);
    const { data: record, error, refresh: refreshRecord } = useLoad(`/admin/requests/${id}`); const [status, setStatus] = useState(''); const [reason, setReason] = useState(''); const [problem, setProblem] = useState(''); const [notice, setNotice] = useState(''); const [amount, setAmount] = useState(''); const [paidAt, setPaidAt] = useState('');
    if (!record) return createPortal(<div className="modal-backdrop admin-request-backdrop" onClick={close}><section className="modal-panel" role="dialog" aria-modal="true" aria-label="Request details" onClick={(e) => e.stopPropagation()}><button ref={closeButton} type="button" className="icon-button" onClick={close} aria-label="Close request">Close</button>{error || 'Loading request...'}</section></div>, document.body);
    const options = ({ Pending: ['Accept', 'Reject'], Accept: ['Cancel', 'Ready to Pickup'], Reject: ['Pending'], 'Ready to Pickup': ['Paid'] })[record.status] ?? [];
    const nextStatus = options.includes(status) ? status : '';
    const canRecordPayment = nextStatus === 'Paid' && record.payment_status !== 'Paid' && Number(record.fee) > 0;
    async function chooseStatus(value) {
        if (savingRef.current || warningRef.current) return;
        if (value === 'Ready to Pickup') {
            warningRef.current = true; setWarningOpen(true);
            const proceed = await confirm({
                title: 'Check the document template first',
                message: 'Please check the document template, resident details, and document content before proceeding to Ready to Pickup. Use Edit request document to review and save any corrections first.',
                confirmLabel: 'Checked, proceed', cancelLabel: 'Go back',
            });
            warningRef.current = false; setWarningOpen(false);
            if (!proceed) { statusSelect.current?.focus(); return; }
        }
        setStatus(value); setAmount(''); setPaidAt(''); setReason(''); setProblem('');
        statusSelect.current?.focus();
    }
    async function recordRelease() {
        if (savingRef.current || !await confirm({ title: 'Confirm document release', message: 'Confirm that the printed document has been signed and handed to the resident at the barangay office.', confirmLabel: 'Record release' })) return;
        savingRef.current = true; setSaving(true); setProblem(''); setNotice('');
        try {
            await api(`/admin/requests/${id}/release`, { method: 'POST' });
            setNotice('Document release recorded.'); refresh(); refreshRecord();
        } catch (e) { setProblem(e.message); }
        finally { savingRef.current = false; setSaving(false); }
    }
    async function saveUpdates(event) {
        event.preventDefault();
        if (savingRef.current || warningRef.current) return;
        setProblem(''); setNotice('');
        if (!nextStatus && !amount) { setProblem('Choose a status or enter payment details.'); return; }
        if (canRecordPayment && (!amount || !paidAt)) { setProblem('Enter the amount received and payment date.'); return; }
        const payload = { ...(nextStatus ? { status: nextStatus, reason } : {}), ...(amount ? { amount_paid: amount, paid_at: paidAt } : {}) };
        savingRef.current = true; setSaving(true);
        try {
            await api(`/admin/requests/${id}/updates`, { method: 'PATCH', body: JSON.stringify(payload) });
            setNotice([nextStatus && `Status updated to ${nextStatus}.`, amount && 'Payment recorded.'].filter(Boolean).join(' '));
            setStatus(''); setReason(''); setAmount(''); setPaidAt('');
            refresh(); refreshRecord();
        } catch (e) { setProblem(e.message); }
        finally { savingRef.current = false; setSaving(false); }
    }
    return createPortal(<><div className="modal-backdrop admin-request-backdrop" onClick={() => { if (!savingRef.current && !warningRef.current && !editorOpen) close(); }}><section className="modal-panel admin-detail" role="dialog" aria-modal="true" aria-labelledby="request-review-title" aria-busy={saving} onClick={(e) => e.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">REQUEST REVIEW</p><h2 id="request-review-title">{record.tracking_number}</h2></div><button ref={closeButton} type="button" className="icon-button" onClick={close} disabled={saving || warningOpen} aria-label="Close request">×</button></div><div className="detail-grid"><span>Resident<b>{record.resident_snapshot?.name}</b></span><span>Document<b>{record.document_snapshot?.name}</b></span><span>Address<b>{record.resident_snapshot?.address}</b></span><span>Email<b>{record.resident_snapshot?.email}</b></span><span>Purpose<b>{record.purpose}</b></span><span>Current status<b><Status>{record.status}</Status></b></span><span>Fee / payment<b>₱{Number(record.fee).toFixed(2)} · {record.payment_status}</b></span></div>
        {record.cancellation_reason && <Notice kind="error">Cancellation reason: {record.cancellation_reason}</Notice>}
        <h3 className="subheading">Requirements</h3><RequirementAttachments uploads={record.uploads} />
        {(options.length > 0 || canRecordPayment) && <form className="form-stack action-form" onSubmit={saveUpdates}><h3 className="subheading">Update request</h3>{options.length > 0 && <><Field label="Next status"><select ref={statusSelect} value={nextStatus} required disabled={saving || warningOpen} onChange={(e) => chooseStatus(e.target.value)}><option value="" disabled hidden>Select status</option>{options.map((value) => <option key={value}>{value}</option>)}</select></Field>{['Reject', 'Cancel'].includes(nextStatus) && <Field label="Reason · required"><textarea value={reason} onChange={(e) => setReason(e.target.value)} rows="2" required /></Field>}</>}{canRecordPayment && <div className="payment-form"><h3 className="subheading">Cash payment</h3><Field label="Amount received"><input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field><Field label="Payment date"><input type="datetime-local" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} required /></Field><small>Saving confirms payment and sets the request status to Paid.</small></div>}<Button type="submit" kind="button-primary" disabled={saving || warningOpen}>{saving ? 'Saving...' : 'Save updates'}</Button></form>}
        {['Accept', 'Ready to Pickup', 'Paid'].includes(record.status) && <div className="action-row"><Button onClick={() => setEditorOpen(true)} kind="button-primary">Edit request document</Button></div>}
        {record.released_at ? <Notice>Released at the barangay office on {new Date(record.released_at).toLocaleString()}.</Notice> : record.status === 'Paid' && record.payment_status === 'Paid' && !record.archived_at && <div className="action-row"><Button kind="button-outline" onClick={recordRelease} disabled={saving || warningOpen}>{saving ? 'Saving…' : 'Record document release'}</Button></div>}
        {!!record.timeline?.length && <><h3 className="subheading">Request activity</h3><div className="timeline">{record.timeline.map(item => <div className="timeline-item" key={item.id}><i /><div><b>{item.note?.startsWith('Printed and signed document released') ? 'Document released' : item.status}</b><small>{new Date(item.created_at).toLocaleString()}{item.actor?.name ? ` · ${item.actor.name}` : ''}</small>{item.note && <p>{item.note}</p>}</div></div>)}</div></>}
        {problem && <Notice kind="error">{problem}</Notice>}{notice && <Notice>{notice}</Notice>}
    </section></div>{editorOpen && <DocumentEditor id={id} close={() => setEditorOpen(false)} />}</>, document.body);
}

function DocumentEditor({ id, close, documentId = null }) {
    const draftPath = documentId ? `/admin/documents/${documentId}/template-draft` : `/admin/requests/${id}/document-draft`;
    const confirm = useConfirm();
    const frameRef = useRef(null);
    const inputHandlerRef = useRef(null);
    const [content, setContent] = useState('');
    const [templateDraft, setTemplateDraft] = useState(null);
    const [legacyLayout, setLegacyLayout] = useState(false);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [saveState, setSaveState] = useState('');
    const [published, setPublished] = useState(false);
    const [problem, setProblem] = useState('');

    async function uploadedTemplateContent(draft) {
        if (!draft.template_word_url) return draft.template_content;
        const response = await networkFetch(draft.template_word_url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('Unable to load the uploaded Word template.');
        let html = await renderWordTemplate(await response.blob());
        for (const [placeholder, value] of Object.entries(draft.template_values ?? {})) html = html.split(placeholder).join(value);
        return html;
    }

    useEffect(() => {
        let active = true;
        api(draftPath).then(async (draft) => {
            let draftContent = draft.content;
            if (documentId && draft.word_template_url) {
                const source = await networkFetch(draft.word_template_url, { credentials: 'same-origin' });
                if (!source.ok) throw new Error('Unable to load the original Word template.');
                draftContent = await renderWordTemplate(await source.blob());
            }
            if (!documentId && draft.render_word_layout) draftContent = await uploadedTemplateContent(draft);
            if (!active) return;
            setContent(draftContent);
            if (documentId && draft.word_template_url || !documentId && draft.render_word_layout) setDirty(true);
            setTemplateDraft(draft);
            setLegacyLayout(Boolean(draft.legacy_layout));
            setSaveState(draft.saved_at ? `Last saved ${new Date(draft.saved_at).toLocaleString()}` : 'New draft');
        }).catch((error) => { if (active) setProblem(error.message); }).finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [id, documentId]);

    async function restoreUploadedTemplate() {
        if (!templateDraft || loading || saving) return;
        if ((dirty || templateDraft.saved_at) && !await confirm({ title: 'Restore uploaded template?', message: 'This replaces the content shown in the editor with the uploaded template layout. The saved draft changes only when you press Save draft.', confirmLabel: 'Restore template' })) return;
        setLoading(true); setProblem('');
        try {
            setContent(await uploadedTemplateContent(templateDraft));
            setDirty(true); setLegacyLayout(false);
        } catch (error) { setProblem(error.message); }
        finally { setLoading(false); }
    }

    function enableEditing() {
        const body = frameRef.current?.contentDocument?.body;
        if (!body) return;
        body.contentEditable = 'true';
        const handler = () => { setDirty(true); setPublished(false); };
        inputHandlerRef.current = handler;
        body.addEventListener('input', handler);
    }

    function format(command, value = null) {
        const frame = frameRef.current;
        frame?.contentWindow?.focus();
        if (frame?.contentDocument?.execCommand(command, false, value)) { setDirty(true); setPublished(false); }
    }

    async function saveDraft() {
        const document = frameRef.current?.contentDocument;
        if (!document?.documentElement) return;
        setSaving(true);
        setPublished(false);
        setProblem('');
        try {
            const savedDocument = document.documentElement.cloneNode(true);
            savedDocument.querySelector('body')?.removeAttribute('contenteditable');
            const result = await api(draftPath, {
                method: 'PUT',
                body: JSON.stringify({ content: savedDocument.outerHTML }),
            });
            setDirty(false);
            setSaveState(`Saved ${new Date(result.saved_at).toLocaleString()}`);
            if (documentId) setPublished(true);
            return true;
        } catch (error) { setProblem(error.message); }
        finally { setSaving(false); }
    }

    async function saveAndPrint() {
        if (await saveDraft()) frameRef.current?.contentWindow?.print();
    }

    async function requestClose() {
        if (dirty && !await confirm({ title: 'Discard unsaved edits?', message: documentId ? 'Your template changes have not been published. Close and discard these changes?' : 'Your changes to this request document have not been saved.', confirmLabel: 'Discard edits', danger: true })) return;
        const body = frameRef.current?.contentDocument?.body;
        if (body && inputHandlerRef.current) body.removeEventListener('input', inputHandlerRef.current);
        close();
    }

    return createPortal(<div className="document-editor-backdrop" onClick={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) requestClose(); }}>
        <section className="document-editor-window" onClick={(event) => event.stopPropagation()}>
            <header className="document-editor-header"><div><p className="eyebrow">{documentId ? 'DOCUMENT TEMPLATE' : 'REQUEST DOCUMENT'}</p><h2>{documentId ? 'Edit document template' : 'Edit document draft'}</h2></div><div><button className="icon-button" type="button" onClick={requestClose} aria-label="Close document editor">×</button></div></header>
            {documentId && published && <div className="document-editor-publish-notice"><Notice>Template saved and published successfully.</Notice></div>}
            <div className="document-editor-toolbar" role="toolbar" aria-label="Document formatting">
                <button className="document-editor-tool" type="button" aria-label="Bold" title="Bold" onClick={() => format('bold')}><b>B</b></button>
                <button className="document-editor-tool" type="button" aria-label="Italic" title="Italic" onClick={() => format('italic')}><i>I</i></button>
                <button className="document-editor-tool" type="button" aria-label="Underline" title="Underline" onClick={() => format('underline')}><u>U</u></button>
                <span className="document-editor-divider" />
                <button className="document-editor-tool" type="button" aria-label="Align left" title="Align left" onClick={() => format('justifyLeft')}>⇤</button>
                <button className="document-editor-tool" type="button" aria-label="Align center" title="Align center" onClick={() => format('justifyCenter')}>↔</button>
                <button className="document-editor-tool" type="button" aria-label="Align right" title="Align right" onClick={() => format('justifyRight')}>⇥</button>
                <select className="document-editor-toolbar-select" aria-label="Font family" defaultValue="Times New Roman" onChange={(event) => format('fontName', event.target.value)}><option>Times New Roman</option><option>Arial</option><option>Calibri</option><option>Georgia</option></select>
                <label className="document-editor-color">Text color<input type="color" aria-label="Text color" defaultValue="#202923" onChange={(event) => format('foreColor', event.target.value)} /></label>
            </div>
            {!documentId && templateDraft?.template_content && <div className="document-editor-template-notice"><span>{legacyLayout ? 'This saved draft uses an older layout. Restore the uploaded template to use its original page formatting.' : 'Use the uploaded template layout to start this document again.'}</span><Button type="button" kind="button-outline" disabled={loading || saving} onClick={restoreUploadedTemplate}>Restore uploaded template</Button></div>}
            <div className="document-editor-canvas">{loading ? <div className="document-editor-loading">Loading request document…</div> : content && <iframe ref={frameRef} className="document-editor-frame" title="Editable request document" sandbox="allow-same-origin allow-modals" srcDoc={content} onLoad={enableEditing} />}</div>
            <footer className="document-editor-footer" aria-busy={loading || saving}><span className="document-editor-save-state">{problem ? <span className="document-editor-error">{problem}</span> : dirty ? 'Unsaved changes' : saveState}</span><div><Button type="button" kind="button-primary" disabled={loading || saving || !content} onClick={saveDraft}>{saving ? 'Saving…' : documentId ? 'Save and publish template' : 'Save draft'}</Button><>{!documentId && <Button type="button" kind="button-outline" disabled={loading || saving} onClick={saveAndPrint}>Save &amp; print</Button>}</></div></footer>
        </section>
    </div>, document.body);
}

function ResidentRegistration({ resident, onClose, onReviewed }) {
    const previousFocus = useRef(document.activeElement);
    const [busy, setBusy] = useState(false);
    const [confirmApproval, setConfirmApproval] = useState(false);
    const confirmApprovalRef = useRef(false);
    const approveButton = useRef(null);
    const cancelApprovalButton = useRef(null);
    const previousApproval = useRef(false);
    confirmApprovalRef.current = confirmApproval;
    useEffect(() => {
        if (confirmApproval) cancelApprovalButton.current?.focus();
        else if (previousApproval.current) approveButton.current?.focus();
        previousApproval.current = confirmApproval;
    }, [confirmApproval]);
    const [reason, setReason] = useState('');
    const [problem, setProblem] = useState('');
    const panel = useRef(null);
    const closeButton = useRef(null);
    const busyRef = useRef(false);
    useEffect(() => {
        closeButton.current?.focus();
        function keyDown(event) {
            if (event.key === 'Escape' && !busyRef.current) {
                if (confirmApprovalRef.current) setConfirmApproval(false);
                else onClose();
            }

        }
        window.addEventListener('keydown', keyDown);
        return () => {
            window.removeEventListener('keydown', keyDown);
            requestAnimationFrame(() => { if (previousFocus.current?.isConnected) previousFocus.current.focus(); });
        };
    }, []);
    async function review(action) {
        if (busyRef.current) return;
        if (action === 'approve' && !confirmApprovalRef.current) return;
        if (action === 'reject' && !reason.trim()) { setProblem('Enter a reason before rejecting this registration.'); return; }
        busyRef.current = true;
        setBusy(true); setProblem('');
        try {
            await api(`/admin/residents/${resident.id}/${action}-registration`, { method: 'POST', body: JSON.stringify(action === 'reject' ? { reason: reason.trim() } : {}) });
            onReviewed(action === 'approve' ? 'Registration approved. The resident can now sign in.' : 'Registration rejected. The account has been permanently deleted.');
        } catch (error) { setProblem(error.message); }
        finally { busyRef.current = false; setBusy(false); }
    }
    const fields = [['First name', resident.first_name], ['Last name', resident.last_name], ['Full name', resident.name], ['Email', resident.email], ['Email verification', resident.email_verified_at ? 'Verified' : 'Not verified'], ['Contact number', resident.phone], ['Barangay', resident.barangay], ['Sitio', resident.sitio], ['Address', resident.address], ['Registration', resident.verification_status === 'verified' ? 'Approved' : resident.verification_status === 'rejected' ? 'Rejected' : 'Pending'], ['Account status', resident.account_status], ['Registered on', resident.created_at ? new Date(resident.created_at).toLocaleString() : null]];
    return createPortal(<div className="admin-resident-backdrop resident-registration-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
        <section ref={panel} className="modal-panel admin-resident-modal resident-registration-dialog" role="dialog" aria-modal="true" aria-labelledby="registration-title" aria-busy={busy}>
            <header className="admin-resident-header"><div><p className="eyebrow">REGISTRATION REVIEW</p><h2 id="registration-title">{resident.name}</h2><p>Review the resident's submitted information and National ID.</p></div><button ref={closeButton} type="button" className="admin-resident-close" aria-label="Close registration" disabled={busy} onClick={onClose}>×</button></header>
            <div className="resident-registration-content">
            <dl className="admin-resident-fields registration-details">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not provided'}</dd></div>)}</dl>
            <section aria-labelledby="registration-id-title"><h3 id="registration-id-title">National ID</h3><div className="registration-id-grid">{['front', 'back'].map(side => <RegistrationId key={side} residentId={resident.id} side={side} />)}</div></section>
            {problem && <div role="alert"><Notice kind="error">{problem}</Notice></div>}
            {resident.verification_status === 'pending' ? <section className="admin-resident-management"><h3>Review decision</h3><p>Approve after checking the registration details and both ID images. Rejecting permanently deletes this account and its uploaded ID images. The user will need to register again.</p><Field label="Reason for rejection"><textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} rows={3} disabled={busy} placeholder="Required when rejecting a registration" /></Field>{confirmApproval ? <div className="registration-approval-check" role="alertdialog" aria-labelledby="approval-check-title" aria-describedby="approval-check-message"><h3 id="approval-check-title">Double-check before approving</h3><p id="approval-check-message">Please double-check {resident.name}'s registration details and both National ID images. Make sure the information is correct and matches the ID. Confirming will approve the account and allow this resident to sign in.</p><div className="admin-resident-actions"><button ref={cancelApprovalButton} type="button" className="button button-outline" disabled={busy} onClick={() => setConfirmApproval(false)}>Cancel and review</button><button type="button" className="button button-primary" disabled={busy} onClick={() => review('approve')}>{busy ? 'Saving…' : 'Confirm approval'}</button></div></div> : <div className="admin-resident-actions"><button ref={approveButton} type="button" className="button button-primary" disabled={busy} onClick={() => { setProblem(''); setConfirmApproval(true); }}>Approve registration</button><Button type="button" kind="button-danger" disabled={busy} onClick={() => review('reject')}>Reject and delete account</Button></div>}</section> : <p>This registration has already been reviewed.</p>}
            </div>
        </section>
    </div>, document.body);
}

function RegistrationId({ residentId, side }) {
    const [failed, setFailed] = useState(false);
    const url = `/api/admin/residents/${residentId}/national-id?side=${side}`;
    return <figure className="registration-id"><figcaption>{side === 'front' ? 'Front of National ID' : 'Back of National ID'}</figcaption>{failed ? <p role="status">ID image unavailable or not uploaded.</p> : <><a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${side} of National ID at full size`}><img src={url} alt={`${side} of resident's National ID`} onError={() => setFailed(true)} /></a><a href={url} target="_blank" rel="noopener noreferrer">Open full-size image</a></>}</figure>;
}

function AdminResidents() {
    const [search, setSearch] = useState('');
    const [submittedSearch, setSubmittedSearch] = useState('');
    const [verification, setVerification] = useState('');
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState(null);
    const [notice, setNotice] = useState('');
    const { data, error, loading, refresh } = useLoad('/admin/residents?search=' + encodeURIComponent(submittedSearch) + '&verification_status=' + verification + '&page=' + page);
    function trackResident(event) { event.preventDefault(); setSubmittedSearch(search.trim()); setPage(1); }
    function reviewed(message) { setSelected(null); setNotice(message); setPage(1); refresh(); }
    return <><div className="section-heading"><h2>Manage residents</h2></div>
        {notice && <div role="status"><Notice>{notice}</Notice></div>}
        <form className="toolbar" onSubmit={trackResident}><Field label="Track resident"><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Resident name or email" /></Field><Button type="submit" kind="button-primary">Search</Button><Field label="All registrations"><select value={verification} onChange={e => { setVerification(e.target.value); setPage(1); }}><option value="">All registrations</option><option value="pending">Pending</option><option value="verified">Approved</option></select></Field></form>
        {error && <Notice kind="error">{error}</Notice>}{loading ? <Loading /> : <div className="table-wrap"><table><thead><tr><th>RESIDENT</th><th>EMAIL</th><th>ADDRESS</th><th>REGISTRATION</th></tr></thead><tbody>{(data?.data ?? []).map(resident => <tr className="admin-resident-row" key={resident.id} onClick={() => { setNotice(''); setSelected(resident); }}><td><button type="button" className="table-link" aria-label={`Open resident ${resident.name}`} onClick={event => { event.stopPropagation(); setNotice(''); setSelected(resident); }}>{resident.name}</button></td><td>{resident.email}</td><td>{resident.address}</td><td>{resident.verification_status === 'verified' ? 'Approved' : resident.verification_status === 'rejected' ? 'Rejected' : 'Pending'}</td></tr>)}</tbody></table>{!data?.data?.length && <Empty>{submittedSearch ? 'Invalid: resident not found.' : 'No registrations found.'}</Empty>}</div>}
        <Pagination data={data} page={page} onChange={setPage} />
        {selected && <ResidentRegistration key={selected.id} resident={selected} onClose={() => setSelected(null)} onReviewed={reviewed} />}
    </>;
}
function WordTemplateUpload({ document, onUploaded }) {
    const [busy, setBusy] = useState(false);
    const [hasFile, setHasFile] = useState(false);
    const [problem, setProblem] = useState('');
    const fileInput = useRef(null);
    const latest = [...(document.templates ?? [])].sort((a, b) => b.id - a.id)[0];
    async function upload(event) {
        event.preventDefault();
        if (busy || !fileInput.current?.files?.length) return;
        const body = new FormData();
        body.append('template', fileInput.current.files[0]);
        setBusy(true); setProblem('');
        try {
            body.append('layout_html', await renderWordTemplate(fileInput.current.files[0]));
            await api(`/admin/documents/${document.id}/template`, { method: 'POST', body });
            fileInput.current.value = ''; setHasFile(false); onUploaded();
        }
        catch (error) { setProblem(error.message); }
        finally { setBusy(false); }
    }
    return <form className="word-template-upload" onSubmit={upload}><p>{latest ? `Current template: ${latest.name}` : 'No Word template uploaded.'}</p><Field label="Word template (.docx)"><input ref={fileInput} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" required disabled={busy} onChange={event => setHasFile(!!event.target.files?.length)} /></Field><Button type="submit" kind="button-primary" disabled={busy || !hasFile}>{busy ? 'Uploading…' : latest ? 'Replace and publish template' : 'Upload and publish template'}</Button>{problem && <div role="alert"><Notice kind="error">{problem}</Notice></div>}</form>;
}
function AdminDocuments() {
    const confirm = useConfirm();
    const { data, error, refresh } = useLoad('/admin/documents');
    const [details, setDetails] = useState(null);
    const [template, setTemplate] = useState(null);
    const [problem, setProblem] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);

    async function toggle(document) {
        if (busyRef.current) return;
        const active = !document.is_active;
        if (!active && !await confirm({ title: 'Deactivate document?', message: 'Are you sure you want to deactivate this document?', confirmLabel: 'Yes', cancelLabel: 'No', danger: true })) return;
        busyRef.current = true; setBusy(true); setProblem(''); setNotice('');
        try {
            await api('/admin/documents/' + document.id, { method: 'PATCH', body: JSON.stringify({ is_active: active }) });
            setNotice(active ? 'Document activated. Residents can request it again.' : 'Document deactivated successfully.');
            refresh();
        } catch (error) { setProblem(error.message); }
        finally { busyRef.current = false; setBusy(false); }
    }

    async function remove(document) {
        if (busyRef.current) return;
        if (!await confirm({ title: 'Delete document?', message: 'Delete ' + document.name + '? This cannot be undone.', confirmLabel: 'Yes', cancelLabel: 'No', danger: true })) return;
        busyRef.current = true; setBusy(true); setProblem(''); setNotice('');
        try {
            await api('/admin/documents/' + document.id, { method: 'DELETE' });
            setNotice('Document deleted successfully.'); refresh();
        } catch (error) { setProblem(error.message); }
        finally { busyRef.current = false; setBusy(false); }
    }

    return <>
        <div className="section-heading"><div><p className="eyebrow">SERVICE CATALOG</p><h2>Documents</h2></div><Button type="button" kind="button-primary" onClick={() => setDetails({ document: null })}>+ Add document</Button></div>
        {error && <Notice kind="error">{error}</Notice>}
        {problem && <FlowMessage title="Invalid" message={problem} onClose={() => setProblem('')} />}
        {notice && <FlowMessage title="Success" message={notice} onClose={() => setNotice('')} />}
        <div className="admin-document-layout catalog-only-layout"><div className="catalog-list">{(data ?? []).map(document => <article className="catalog-row" key={document.id}>
            <div><b>{document.name}</b><p>{document.description}</p><small>{'\u20b1'}{Number(document.fee).toFixed(2)} &middot; {(document.requirements ?? []).length} requirements &middot; {document.requests_count ?? document.requests?.length ?? 0} requests</small><WordTemplateUpload document={document} onUploaded={() => { setNotice('Word template published to the resident catalog.'); refresh(); }} /></div>
            <div className="catalog-actions" role="group" aria-label={document.name + ' actions'}>
                <Status>{document.is_active ? 'Active' : 'Inactive'}</Status>
                <button type="button" className="catalog-action catalog-action-details" disabled={busy} onClick={() => setDetails({ document })}>Edit details</button>
                <button type="button" className="catalog-action catalog-action-edit" disabled={busy} onClick={() => setTemplate(document)}>Edit template</button>
                <button type="button" className={'catalog-action ' + (document.is_active ? 'catalog-action-deactivate' : 'catalog-action-activate')} disabled={busy} onClick={() => toggle(document)}>{document.is_active ? 'Deactivate' : 'Activate'}</button>
                <button type="button" className="catalog-action catalog-action-delete" disabled={busy} onClick={() => remove(document)}>Delete</button>
            </div>
        </article>)}</div></div>
        {template && <DocumentEditor documentId={template.id} close={() => { setTemplate(null); refresh(); }} />}
        {details && <DocumentDetailsForm key={details.document?.id ?? 'new'} document={details.document} close={() => setDetails(null)} onSaved={message => { setDetails(null); setNotice(message); refresh(); }} />}
    </>;
}

function DocumentDetailsForm({ document: record, close, onSaved }) {
    const [name, setName] = useState(record?.name ?? '');
    const [description, setDescription] = useState(record?.description ?? '');
    const [purpose, setPurpose] = useState(record?.purpose ?? '');
    const [fee, setFee] = useState(record?.fee ?? '');
    const [requirements, setRequirements] = useState((record?.requirements ?? []).join('\n'));
    const [problem, setProblem] = useState('');
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const nameInput = useRef(null);
    const titleId = useId();
    useEffect(() => {
        const previousFocus = document.activeElement;
        nameInput.current?.focus();
        const handleKey = event => { if (event.key === 'Escape' && !savingRef.current) close(); };
        window.addEventListener('keydown', handleKey);
        return () => { window.removeEventListener('keydown', handleKey); if (previousFocus?.isConnected) previousFocus.focus(); };
    }, []);

    async function save(event) {
        event.preventDefault();
        if (savingRef.current) return;
        savingRef.current = true; setSaving(true); setProblem('');
        const payload = { name, description, purpose, fee, requirements: requirements.split('\n').map(item => item.trim()).filter(Boolean) };
        try {
            await api(record ? '/admin/documents/' + record.id : '/admin/documents', { method: record ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
            onSaved(record ? 'Document details updated.' : 'Document added.');
        } catch (error) { setProblem(error.message); }
        finally { savingRef.current = false; setSaving(false); }
    }

    return createPortal(<div className="admin-resident-backdrop documents-add-backdrop document-details-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !savingRef.current) close(); }}>
        <section className="modal-panel admin-resident-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={saving}>
            <header className="admin-resident-header"><h2 id={titleId}>{record ? 'Edit document details' : 'Add document'}</h2><button type="button" className="admin-resident-close" aria-label={record ? 'Close edit document details' : 'Close add document'} disabled={saving} onClick={close}>&times;</button></header>
            <form className="settings-section form-stack" onSubmit={save}>
                {problem && <div role="alert"><Notice kind="error">{problem}</Notice></div>}
                <Field label="Document name"><input ref={nameInput} value={name} onChange={event => setName(event.target.value)} maxLength={150} required disabled={saving} /></Field>
                <Field label="Description"><textarea value={description} onChange={event => setDescription(event.target.value)} rows={2} maxLength={2000} required disabled={saving} /></Field>
                <Field label="Purpose"><textarea value={purpose} onChange={event => setPurpose(event.target.value)} rows={2} maxLength={2000} required disabled={saving} /></Field>
                <Field label="Fee (PHP)"><input type="number" step="0.01" min="0" max="99999999" value={fee} onChange={event => setFee(event.target.value)} required disabled={saving} /></Field>
                <Field label="Requirements (one per line)"><textarea value={requirements} onChange={event => setRequirements(event.target.value)} rows={3} required disabled={saving} /></Field>
                <Button type="submit" kind="button-primary" disabled={saving}>{saving ? 'Saving...' : record ? 'Save changes' : 'Add document'}</Button>
                <Button type="button" kind="button-outline" disabled={saving} onClick={close}>Cancel</Button>
            </form>
        </section>
    </div>, document.body);
}

function Pagination({ data, page, onChange }) {
    if (!data || data.last_page <= 1) return null;
    return <div className="action-row"><Button kind="button-outline" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</Button><span>Page {page} of {data.last_page}</span><Button kind="button-outline" disabled={page >= data.last_page} onClick={() => onChange(page + 1)}>Next</Button></div>;
}

function AdminNotifications() {
    const [page, setPage] = useState(1);
    const [residentPage, setResidentPage] = useState(1);
    const [search, setSearch] = useState('');
    const [recipientType, setRecipientType] = useState('all');
    const [selected, setSelected] = useState({});
    const [notice, setNotice] = useState('');
    const [problem, setProblem] = useState('');
    const [busy, setBusy] = useState(false);
    const [composing, setComposing] = useState(false);
    const composePanel = useRef(null);
    const titleInput = useRef(null);
    const busyRef = useRef(false);
    useEffect(() => {
        if (!composing) return;
        const previousFocus = document.activeElement;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        titleInput.current?.focus({ preventScroll: true });
        function keyDown(event) {
            if (event.key === 'Escape' && !busyRef.current) setComposing(false);

        }
        window.addEventListener('keydown', keyDown);
        return () => { document.body.style.overflow = previousOverflow; window.removeEventListener('keydown', keyDown); if (previousFocus?.isConnected) previousFocus.focus(); };
    }, [composing]);
    const { data, error, refresh } = useLoad(`/admin/notifications?page=${page}`);
    const { data: residents, error: residentsError } = useLoad(`/admin/residents?search=${encodeURIComponent(search)}&page=${residentPage}`);
    function choose(resident, checked) {
        setSelected(current => {
            if (recipientType === 'individual') return checked ? { [resident.id]: resident.name } : {};
            const next = { ...current }; if (checked) next[resident.id] = resident.name; else delete next[resident.id]; return next;
        });
    }
    async function send(event) {
        event.preventDefault();
        if (busyRef.current) return;
        setProblem(''); setNotice('');
        const element = event.currentTarget;
        const form = new FormData(element);
        form.set('priority', 'normal');
        const ids = Object.keys(selected);
        if (recipientType !== 'all' && (!ids.length || (recipientType === 'individual' && ids.length !== 1))) { setProblem('Choose the notification recipient(s).'); return; }
        form.set('recipient_type', recipientType);
        if (recipientType !== 'all') ids.forEach(id => form.append('resident_ids[]', id));
        busyRef.current = true; setBusy(true);
        try {
            const result = await api('/admin/notifications', { method: 'POST', body: form });
            setNotice(`Notification sent to ${result.sent_to} resident(s).`);
            element.reset(); setSelected({}); setRecipientType('all'); setComposing(false); setPage(1); refresh();
        } catch (e) { setProblem(e.message); } finally { busyRef.current = false; setBusy(false); }
    }
    return <section className="notifications-inbox admin-notifications-page"><div className="social-notifications-heading"><div><h2>Notifications</h2><p>Announcements and updates sent to your residents.</p></div><Button type="button" kind="button-primary" onClick={() => { setProblem(''); setComposing(true); }}>+ Create notification</Button></div>{notice && <FlowMessage title="Notification sent" message={notice} onClose={() => setNotice('')} />}{problem && !composing && <FlowMessage title="Invalid" message={problem} onClose={() => setProblem('')} />}{(error || residentsError) && <Notice kind="error">{error || residentsError}</Notice>}
        <ResidentNotifications title="For you" subtitle="Registration alerts and system updates for your admin account." />
        {composing && createPortal(<div className="admin-resident-backdrop notification-compose-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busyRef.current) setComposing(false); }}><section ref={composePanel} className="modal-panel admin-resident-modal notification-compose" role="dialog" aria-modal="true" aria-labelledby="compose-title" aria-busy={busy}><header className="admin-resident-header"><div><p className="eyebrow">ANNOUNCEMENT</p><h2 id="compose-title">Create notification</h2></div><button type="button" className="admin-resident-close" aria-label="Close notification form" disabled={busy} onClick={() => setComposing(false)}>×</button></header><form className="notification-compose-form" noValidate onSubmit={send}><div className="notification-compose-body form-stack">
            {problem && <div role="alert"><Notice kind="error">{problem}</Notice></div>}
            <Field label="Title"><input ref={titleInput} name="title" maxLength="150" required /></Field>
            <Field label="Message"><textarea name="message" rows="4" maxLength="3000" required /></Field>
            <Field label="Recipient group"><select value={recipientType} onChange={e => { setRecipientType(e.target.value); setSelected({}); }}><option value="all">All residents</option><option value="individual">Specific resident</option><option value="selected">Custom group</option></select></Field>
            {recipientType !== 'all' && <><Field label="Find residents"><input value={search} onChange={e => { setSearch(e.target.value); setResidentPage(1); }} placeholder="Name or email" /></Field>
                <div className="notification-list">{(residents?.data ?? []).map(resident => <label className="toggle-row" key={resident.id}><span>{resident.name}<small> · {resident.email}</small></span><input type={recipientType === 'individual' ? 'radio' : 'checkbox'} name="recipient_selection" checked={Boolean(selected[resident.id])} onChange={e => choose(resident, e.target.checked)} /></label>)}</div>
                <Pagination data={residents} page={residentPage} onChange={setResidentPage} /><p>{Object.values(selected).join(', ') || 'No residents selected.'}</p>
            </>}
            </div><footer className="notification-compose-footer"><Button type="button" kind="button-outline" disabled={busy} onClick={() => setComposing(false)}>Cancel</Button><Button type="submit" kind="button-primary" disabled={busy}>{busy ? 'Sending...' : 'Send notification'}</Button></footer>
        </form></section></div>, document.body)}<div className="notification-history-header"><h3>Recent activity</h3><span>Newest first</span></div><NotificationFeed items={data?.data ?? []} />{!data?.data?.length && <div className="social-note-empty"><Icon name="bell" /><h3>No notifications sent yet</h3><p>Create a notification to share an update with your residents.</p></div>}<Pagination data={data} page={page} onChange={setPage} /></section>;
}

function AdminReports() {
    return <><div className="section-heading"><h2>Reports</h2></div><TransactionReports /><AdminRequestReports /></>;
}

function TransactionReports() {
    const emptyFilters = { from: '', to: '', status: '', payment_status: '', document_id: '' };
    const [inputs, setInputs] = useState(emptyFilters);
    const [filters, setFilters] = useState(emptyFilters);
    const [page, setPage] = useState(1);
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    const { data, error, loading } = useLoad(`/admin/transaction-reports?${query}&page=${page}`);
    const { data: documents } = useLoad('/admin/documents');
    const summary = data?.summary;
    const money = value => `PHP ${Number(value ?? 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    function change(event) { setInputs(current => ({ ...current, [event.target.name]: event.target.value })); }
    function apply(event) { event.preventDefault(); setPage(1); setFilters({ ...inputs }); }
    return <section className="section-block transaction-reports" aria-labelledby="transaction-report-title">
        <div className="section-heading"><div><h3 id="transaction-report-title">Request and transaction report</h3><p className="muted">Filter by request submission date. Includes archived requests and all payments recorded for the matching requests.</p></div></div>
        <form className="toolbar" onSubmit={apply}>
            <Field label="From"><input name="from" type="date" value={inputs.from} max={inputs.to || undefined} onChange={change} /></Field>
            <Field label="To"><input name="to" type="date" value={inputs.to} min={inputs.from || undefined} onChange={change} /></Field>
            <Field label="Document"><select name="document_id" value={inputs.document_id} onChange={change}><option value="">All documents</option>{(documents ?? []).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field>
            <Field label="Status"><select name="status" value={inputs.status} onChange={change}><option value="">All statuses</option>{['Pending', 'Accept', 'Reject', 'Cancel', 'Ready to Pickup', 'Paid'].map(status => <option key={status}>{status}</option>)}</select></Field>
            <Field label="Payment"><select name="payment_status" value={inputs.payment_status} onChange={change}><option value="">Any payment</option><option>Paid</option><option>Unpaid</option></select></Field>
            <Button type="submit" kind="button-primary">Generate report</Button>
            <Button kind="button-outline" onClick={() => { setInputs(emptyFilters); setFilters(emptyFilters); setPage(1); }}>Reset</Button>
            <a className="button button-outline" href={`/api/admin/transaction-reports/export?${query}`} download>Download CSV</a>
        </form>
        {error && <Notice kind="error">{error}</Notice>}
        {loading ? <Loading /> : summary && <>
            <div className="transaction-summary" aria-label="Report totals">
                <div><span>Requests</span><strong>{summary.requests}</strong></div>
                <div><span>Total request fees</span><strong>{money(summary.fees)}</strong></div>
                <div><span>Payments collected</span><strong>{money(summary.collected)}</strong></div>
                <div><span>Documents released</span><strong>{summary.released}</strong></div>
            </div>
            <p className="muted">{Object.entries(summary.by_status).map(([status, total]) => `${status}: ${total}`).join(' · ') || 'No matching requests.'}</p>
            <div className="table-wrap"><table><thead><tr><th>REQUEST</th><th>RESIDENT</th><th>DOCUMENT</th><th>SUBMITTED</th><th>STATUS</th><th>FEE</th><th>COLLECTED</th><th>RELEASED</th></tr></thead><tbody>{data.records.data.map(record => <tr key={record.id}><td>{record.tracking_number}</td><td>{record.resident_snapshot?.name}</td><td>{record.document_snapshot?.name}</td><td>{new Date(record.submitted_at).toLocaleDateString()}</td><td><Status>{record.status}</Status></td><td>{money(record.fee)}</td><td>{money(record.amount_collected)}</td><td>{record.released_at ? new Date(record.released_at).toLocaleString() : 'Not yet released'}</td></tr>)}</tbody></table></div>
            {!data.records.data.length && <Empty>No transactions match these filters.</Empty>}
            <Pagination data={data.records} page={page} onChange={setPage} />
        </>}
    </section>;
}

function AdminRequestReports() {
    const [page, setPage] = useState(1);
    const [selectedId, setSelectedId] = useState(null);
    const [problem, setProblem] = useState('');
    const [busy, setBusy] = useState(false);
    const { data, error, refresh } = useLoad(`/admin/reports?page=${page}`);
    async function markAllRead() {
        setBusy(true);
        try { await api('/admin/reports/read-all', { method: 'PATCH' }); refresh(); }
        catch (e) { setProblem(e.message); } finally { setBusy(false); }
    }
    return <section className="section-block"><div className="section-heading"><h3>Submitted requests</h3><Button kind="button-outline" onClick={markAllRead} disabled={busy}>Mark all as read</Button></div>
        {(error || problem) && <Notice kind="error">{error || problem}</Notice>}
        <div className="table-wrap"><table><thead><tr><th>REQUEST</th><th>RESIDENT</th><th>DOCUMENT</th><th>STATUS</th><th>READ</th></tr></thead><tbody>{(data?.data ?? []).map(record => <tr className={`admin-report-row ${record.admin_read_at ? 'admin-report-read' : ''}`} key={record.id} onClick={() => setSelectedId(record.id)}><td><button type="button" className="table-link" aria-label={`Open report ${record.tracking_number}`} onClick={event => { event.stopPropagation(); setSelectedId(record.id); }}>{record.tracking_number}</button></td><td>{record.resident?.name}</td><td>{record.document_snapshot?.name}</td><td><Status>{record.status}</Status></td><td>{record.admin_read_at ? 'Read' : 'Unread'}</td></tr>)}</tbody></table></div>
        {!data?.data?.length && <Empty>No submitted requests.</Empty>}<Pagination data={data} page={page} onChange={setPage} />
        {selectedId && <AdminReportContent id={selectedId} close={() => { setSelectedId(null); refresh(); }} />}
    </section>;
}

function AdminReportContent({ id, close }) {
    const { data, error } = useLoad('/admin/reports/' + id);
    return <FlowMessage className="document-content-dialog" title="Document content" message={error || (data ? <><span className="table-sub">{data.document_snapshot?.name}</span><span className="table-sub">{data.resident_snapshot?.name}</span><span className="table-sub">{data.purpose}</span><span className="table-sub">{data.status}</span></> : 'Loading…')} onClose={close} />;
}

function AdminSettings() {
    return <><div className="section-heading"><h2>Admin settings</h2></div><ResidentSettings /></>;
}

createRoot(document.getElementById('app')).render(<><App /><DialogAccessibility /></>);
