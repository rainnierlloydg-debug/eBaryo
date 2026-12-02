-- Run after deployment, using the Supabase SQL editor as project owner.
-- Enable pg_cron and pg_net in Supabase Integrations first.
-- Create Vault secrets in the Dashboard:
-- ebaryo_app_url = the canonical https://...vercel.app URL
-- ebaryo_cron_secret = the same random value as Vercel CRON_SECRET
-- Do not put literal application secrets in this SQL file.

select cron.schedule(
    'ebaryo-scheduler',
    '* * * * *',
    $job$
    select net.http_get(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'ebaryo_app_url') || '/api/maintenance/scheduled',
        headers := jsonb_build_object(
            'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'ebaryo_cron_secret')
        ),
        timeout_milliseconds := 30000
    );
    $job$
);
