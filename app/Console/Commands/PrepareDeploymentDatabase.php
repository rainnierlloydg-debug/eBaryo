<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;

class PrepareDeploymentDatabase extends Command
{
    protected $signature = 'deploy:database {--seed : Create the initial admin and document catalog if no admin exists}';
    protected $description = 'Create the isolated Supabase schema and apply non-destructive eBaryo migrations';

    public function handle(): int
    {
        if (config('database.default') !== 'pgsql') {
            $this->error('This command requires the Supabase PostgreSQL connection.');
            return self::FAILURE;
        }
        if ($url = env('DB_MIGRATION_URL')) {
            config(['database.connections.pgsql.url' => $url]);
            DB::purge('pgsql');
        }
        $schema = config('database.connections.pgsql.search_path');
        if (! is_string($schema) || ! preg_match('/\A[a-zA-Z_][a-zA-Z0-9_]*\z/', $schema) || $schema === 'public') {
            $this->error('Set DB_SCHEMA to a dedicated schema, such as ebaryo.');
            return self::FAILURE;
        }
        if (! DB::selectOne('select 1 from pg_namespace where nspname = ?', [$schema])) {
            DB::statement('CREATE SCHEMA "'.$schema.'"');
        }
        $code = Artisan::call('migrate', ['--force' => true]);
        $this->output->write(Artisan::output());
        if ($code !== 0) return self::FAILURE;
        if ($this->option('seed')) {
            if (DB::table('users')->where('role', 'admin')->exists()) {
                $this->warn('An admin already exists; seeding skipped to preserve its credentials and existing catalog.');
            } elseif (! env('ADMIN_EMAIL') || strlen((string) env('ADMIN_PASSWORD')) < 16) {
                $this->error('Set ADMIN_EMAIL and a unique ADMIN_PASSWORD of at least 16 characters before initial seeding.');
                return self::FAILURE;
            } else {
                $code = Artisan::call('db:seed', ['--force' => true]);
                $this->output->write(Artisan::output());
            }
        }
        return $code === 0 ? self::SUCCESS : self::FAILURE;
    }
}
