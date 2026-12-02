<?php

namespace App\Http\Controllers;

use App\Mail\PasswordResetOtp;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class PasswordResetController extends Controller
{
    private function key(string $email): string
    {
        return 'password-reset:'.hash('sha256', $email);
    }

    public function send(Request $request)
    {
        $data = $request->validate(['email' => ['required', 'email', 'max:255']]);
        $transport = config('mail.mailers.'.config('mail.default').'.transport');
        if (! in_array($transport, ['smtp', 'sendmail', 'ses', 'ses-v2', 'postmark', 'resend', 'mailgun'], true)) {
            return response()->json(['message' => 'Email delivery is temporarily unavailable. Please try again later.'], 503);
        }
        $email = Str::lower(trim($data['email']));
        $key = $this->key($email).':send';
        if (RateLimiter::tooManyAttempts($key, 1)) {
            throw ValidationException::withMessages(['email' => 'Please wait one minute before requesting another OTP email.']);
        }
        RateLimiter::hit($key, 60);

        $user = User::whereRaw('LOWER(email) = ?', [$email])->first();
        if ($user) {
            $resetToken = (string) random_int(100000, 999999);
            try {
                DB::transaction(function () use ($user, $resetToken): void {
                    User::whereKey($user->id)->lockForUpdate()->firstOrFail();
                    $previous = DB::table('password_reset_tokens')->where('email', $user->email)->first();
                    while ($previous && Hash::check($resetToken, $previous->token)) {
                        $resetToken = (string) random_int(100000, 999999);
                    }
                    DB::table('password_reset_tokens')->updateOrInsert(
                        ['email' => $user->email],
                        ['token' => Hash::make($resetToken), 'created_at' => now()]
                    );
                    Mail::to($user->email)->send(new PasswordResetOtp($resetToken));
                });
            } catch (\Throwable $exception) {
                report($exception);
                RateLimiter::clear($key);

                return response()->json(['message' => 'Email could not be sent. Please try again later.'], 503);
            }
        }

        $request->session()->forget('password_reset_verification');
        return response()->json(['message' => 'If this email is registered, a 6-digit OTP has been sent. Use it within 10 minutes to reset your password.']);
    }

    public function verify(Request $request)
    {
        $data = $request->validate([
            'email' => ['required', 'email', 'max:255'],
            'otp' => ['required', 'string', 'regex:/^[0-9]{6}$/'],
            'verification_id' => ['sometimes', 'required', 'uuid'],
        ], [
            'otp.required' => 'Enter the 6-digit OTP sent to your email.',
            'otp.regex' => 'OTP must contain exactly 6 digits.',
        ]);
        $email = Str::lower(trim($data['email']));
        $key = $this->key($email).':verify';
        if (RateLimiter::tooManyAttempts($key, 5)) {
            throw ValidationException::withMessages(['otp' => 'Too many attempts. Please wait 10 minutes before trying again.']);
        }
        RateLimiter::hit($key, 600);

        $previousVerification = $request->session()->get('password_reset_verification');
        $resetToken = DB::transaction(function () use ($email, $data, $previousVerification): string {
            $user = User::whereRaw('LOWER(email) = ?', [$email])->lockForUpdate()->first();
            $token = $user ? DB::table('password_reset_tokens')->where('email', $user->email)->lockForUpdate()->first() : null;
            if (! $token || ! $token->created_at || Carbon::parse($token->created_at)->addMinutes(10)->lte(now())) {
                throw ValidationException::withMessages(['otp' => 'Invalid or expired OTP. Request a new code and try again.']);
            }
            // A lost HTTP response must not strand a valid code. Only the exact
            // attempt in the same session can recover its existing authorization.
            if (isset($data['verification_id']) && is_array($previousVerification)
                && ($previousVerification['email'] ?? null) === $email
                && hash_equals($previousVerification['verification_id'] ?? '', $data['verification_id'])
                && hash_equals($previousVerification['otp_fingerprint'] ?? '', hash('sha256', $data['otp']))
                && is_string($previousVerification['reset_token'] ?? null)
                && Hash::check($previousVerification['reset_token'], $token->token)) {
                return $previousVerification['reset_token'];
            }
            if (! Hash::check($data['otp'], $token->token)) {
                throw ValidationException::withMessages(['otp' => 'Invalid or expired OTP. Request a new code and try again.']);
            }
            // Consume the OTP and issue a separate, single-use password reset authorization.
            $resetToken = Str::random(64);
            DB::table('password_reset_tokens')->where('email', $user->email)->update(['token' => Hash::make($resetToken)]);

            return $resetToken;
        });

        if (isset($data['verification_id'])) {
            $request->session()->put('password_reset_verification', [
                'verification_id' => $data['verification_id'], 'email' => $email,
                'otp_fingerprint' => hash('sha256', $data['otp']), 'reset_token' => $resetToken,
            ]);
        }

        return response()->json(['message' => 'OTP verified. You can now choose a new password.', 'reset_token' => $resetToken]);
    }

    public function reset(Request $request)
    {
        $data = $request->validate([
            'email' => ['required', 'email', 'max:255'],
            'reset_token' => ['required', 'string', 'size:64', 'alpha_num:ascii'],
            'password' => ['required', 'string', 'min:8', 'max:72', 'confirmed'],
        ], [
            'reset_token.required' => 'Verify your OTP before changing your password.',
            'password.confirmed' => 'Password confirmation does not match.',
        ]);
        $email = Str::lower(trim($data['email']));

        DB::transaction(function () use ($email, $data): void {
            $user = User::whereRaw('LOWER(email) = ?', [$email])->lockForUpdate()->first();
            $token = $user ? DB::table('password_reset_tokens')->where('email', $user->email)->lockForUpdate()->first() : null;
            if (! $token || ! $token->created_at || Carbon::parse($token->created_at)->addMinutes(10)->lte(now()) || ! Hash::check($data['reset_token'], $token->token)) {
                throw ValidationException::withMessages(['reset_token' => 'Password reset authorization has expired or is invalid. Request a new OTP.']);
            }
            $user->forceFill(['password' => $data['password'], 'remember_token' => Str::random(60)])->save();
            DB::table('password_reset_tokens')->where('email', $user->email)->delete();
            if (config('session.driver') === 'database') {
                DB::table(config('session.table', 'sessions'))->where('user_id', $user->id)->delete();
            }
        });

        $request->session()->forget('password_reset_verification');
        return response()->json(['message' => 'Password updated. You can now log in with your new password.']);
    }
}
