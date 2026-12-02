<?php

namespace App\Services;

use App\Mail\RegistrationEmailConfirmation;
use App\Models\ResidentNotification;
use App\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class RegistrationEmailVerification
{
    public function ensureMailDelivery(): void
    {
        $transport = config('mail.mailers.'.config('mail.default').'.transport');
        abort_unless(in_array($transport, ['smtp', 'sendmail', 'ses', 'ses-v2', 'postmark', 'resend', 'mailgun'], true),
            503, 'Email delivery is temporarily unavailable. Please try again later.');
    }

    public function start(User $resident): array
    {
        $this->ensureMailDelivery();
        return DB::transaction(function () use ($resident): array {
            $resident = User::whereKey($resident->id)->lockForUpdate()->firstOrFail();
            $this->ensurePending($resident);
            $existing = DB::table('registration_email_verifications')->where('user_id', $resident->id)->lockForUpdate()->first();
            $token = Str::random(64);
            // Browser management tokens cannot confirm email ownership.
            // Resuming during cooldown preserves the emailed confirmation link.
            if ($existing && Carbon::parse($existing->sent_at)->addSeconds(60)->isFuture()) {
                DB::table('registration_email_verifications')->where('id', $existing->id)
                    ->update(['challenge_hash' => hash('sha256', $token), 'updated_at' => now()]);
                return $this->details($resident, $token, $existing->sent_at, $existing->expires_at);
            }
            $confirmation = Str::random(64);
            $sent = now();
            DB::table('registration_email_verifications')->updateOrInsert(['user_id' => $resident->id], [
                'challenge_hash' => hash('sha256', $token), 'confirmation_hash' => hash('sha256', $confirmation),
                'expires_at' => $sent->copy()->addMinutes(10), 'sent_at' => $sent,
                'created_at' => $existing?->created_at ?? $sent, 'updated_at' => $sent,
            ]);
            Mail::to($resident->email)->send(new RegistrationEmailConfirmation(url('/confirm-registration-email').'?token='.$confirmation));
            return $this->details($resident, $token, $sent, $sent->copy()->addMinutes(10));
        });
    }

    public function resend(string $token, ?string $email = null): array
    {
        $this->ensureMailDelivery();
        return DB::transaction(function () use ($token, $email): array {
            [$record, $resident] = $this->challenge($token);
            $this->ensurePending($resident);
            if (Carbon::parse($record->sent_at)->addSeconds(60)->isFuture()) {
                throw ValidationException::withMessages(['email' => 'Please wait one minute before requesting another confirmation email.']);
            }
            if ($email !== null) {
                if (User::whereRaw('LOWER(email) = ?', [$email])->where('id', '!=', $resident->id)->exists()) {
                    throw ValidationException::withMessages(['email' => 'This email address is already registered.']);
                }
                $resident->update(['email' => $email]);
            }
            $confirmation = Str::random(64);
            $sent = now();
            DB::table('registration_email_verifications')->where('id', $record->id)->update([
                'confirmation_hash' => hash('sha256', $confirmation), 'expires_at' => $sent->copy()->addMinutes(10),
                'sent_at' => $sent, 'updated_at' => $sent,
            ]);
            Mail::to($resident->email)->send(new RegistrationEmailConfirmation(url('/confirm-registration-email').'?token='.$confirmation));
            return $this->details($resident, $token, $sent, $sent->copy()->addMinutes(10));
        });
    }

    public function verify(string $token): User
    {
        return DB::transaction(function () use ($token): User {
            $hash = hash('sha256', $token);
            $reference = DB::table('registration_email_verifications')->where('confirmation_hash', $hash)->first();
            if (! $reference) throw ValidationException::withMessages(['confirmation_token' => 'This confirmation link is invalid or has already been used. Sign in to request a new email.']);
            $resident = User::whereKey($reference->user_id)->lockForUpdate()->firstOrFail();
            $record = DB::table('registration_email_verifications')->where('confirmation_hash', $hash)->lockForUpdate()->first();
            if (! $record || Carbon::parse($record->expires_at)->lte(now())) {
                throw ValidationException::withMessages(['confirmation_token' => 'This confirmation link has expired or been replaced. Sign in to request a new email.']);
            }
            $this->ensurePending($resident);
            $resident->forceFill(['email_verified_at' => now()])->save();
            DB::table('registration_email_verifications')->where('id', $record->id)->delete();
            foreach (User::where('role', 'admin')->where('account_status', 'active')->get() as $admin) {
                ResidentNotification::create([
                    'user_id' => $admin->id, 'title' => 'Registration awaiting review',
                    'message' => "{$resident->name} verified their email and submitted a resident registration for ID review.",
                    'priority' => 'important',
                ]);
            }
            return $resident->fresh();
        });
    }

    private function challenge(string $token): array
    {
        $hash = hash('sha256', $token);
        $record = null;
        $reference = DB::table('registration_email_verifications')->where('challenge_hash', $hash)->first();
        if ($reference) {
            $resident = User::whereKey($reference->user_id)->lockForUpdate()->firstOrFail();
            $record = DB::table('registration_email_verifications')->where('challenge_hash', $hash)->lockForUpdate()->first();
        }
        if (! $record) throw ValidationException::withMessages(['email' => 'This registration session is no longer valid. Sign in with your registration email and password to resume verification.']);
        return [$record, $resident];
    }

    private function ensurePending(User $resident): void
    {
        if ($resident->role !== 'resident' || $resident->account_status !== 'pending' || $resident->email_verified_at !== null) {
            throw ValidationException::withMessages(['email' => 'This registration is not awaiting email verification.']);
        }
    }

    private function details(User $resident, string $token, mixed $sent, mixed $expires): array
    {
        return [
            'status' => 'email_verification_required', 'registration_token' => $token, 'email' => $resident->email,
            'registration_id' => $resident->id,
            'status_path' => URL::temporarySignedRoute('registration.status', now()->addHour(), ['resident' => $resident->id], absolute: false),
            'expires_at' => Carbon::parse($expires)->toIso8601String(),
            'resend_after' => max(0, Carbon::parse($sent)->addSeconds(60)->timestamp - now()->timestamp),
            'message' => 'Click "Yes, this is me" in the confirmation email. Your registration will reach the Barangay Admin only after email verification.',
        ];
    }
}
