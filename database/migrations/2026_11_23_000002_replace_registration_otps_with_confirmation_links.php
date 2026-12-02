<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::rename('registration_email_otps', 'registration_email_verifications');
        Schema::table('registration_email_verifications', function (Blueprint $table) {
            $table->renameColumn('otp_hash', 'confirmation_hash');
            $table->dropColumn('attempts');
        });
        // Old codes cannot confirm registrations. Existing browser sessions may resend immediately.
        DB::table('registration_email_verifications')->update(['expires_at' => now(), 'sent_at' => now()->subMinute()]);
    }

    public function down(): void
    {
        Schema::table('registration_email_verifications', function (Blueprint $table) {
            $table->renameColumn('confirmation_hash', 'otp_hash');
            $table->unsignedSmallInteger('attempts')->default(0);
        });
        DB::table('registration_email_verifications')->update(['expires_at' => now(), 'sent_at' => now()->subMinute()]);
        Schema::rename('registration_email_verifications', 'registration_email_otps');
    }
};
