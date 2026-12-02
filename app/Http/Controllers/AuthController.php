<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\RegistrationEmailVerification;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\ValidationException;

class AuthController extends Controller
{
    private const REGISTRATION_EMAIL_PATTERN = '/\A[a-z0-9]+(?:\.[a-z0-9]+)*(?:\+[a-z0-9._-]+)?@gmail\.com\z/i';

    public function register(Request $request, RegistrationEmailVerification $verification)
    {
        if (is_string($request->input('email'))) $request->merge(['email' => Str::lower(trim($request->input('email')))]);
        $data = $request->validate([
            'first_name' => ['required', 'string', 'max:75', 'regex:/\A\p{L}[\p{L}\p{M} ]*\z/u'],
            'last_name' => ['required', 'string', 'max:75', 'regex:/\A\p{L}[\p{L}\p{M} ]*\z/u'],
            'email' => ['required', 'email', 'max:255', 'regex:'.self::REGISTRATION_EMAIL_PATTERN, 'unique:users,email'],
            'phone' => ['required', 'string', 'regex:/^09[0-9]{9}$/', 'unique:users,phone'],
            'barangay' => ['required', 'string', 'max:100'],
            'sitio' => ['required', 'string', 'max:100'],
            'national_id_front' => ['required', 'image', 'mimes:jpg,jpeg,png', 'max:8192'],
            'national_id_back' => ['required', 'image', 'mimes:jpg,jpeg,png', 'max:8192'],
            'password' => ['required', 'string', 'min:8', 'confirmed'],
        ], [
            'email.email' => 'Enter a valid Gmail address (e.g. yourname@gmail.com).',
            'email.regex' => 'Registration requires a valid email address ending in @gmail.com.',
            'first_name.regex' => 'First name must contain letters and spaces only.',
            'last_name.regex' => 'Last name must contain letters and spaces only.',
            'phone.regex' => 'Contact number must be 11 digits starting with 09 (e.g. 09123456789).',
            'phone.unique' => 'This contact number is already registered.',
        ]);

        $verification->ensureMailDelivery();
        $files = [];
        try {
            $challenge = DB::transaction(function () use ($request, $data, $verification, &$files): array {
                foreach (['national_id_front', 'national_id_back'] as $side) {
                    $path = $request->file($side)->store('national-ids');
                    if (! $path) throw new \RuntimeException('Unable to store registration ID.');
                    $files[$side] = $path;
                }
                $resident = User::create([
                    'first_name' => $data['first_name'], 'last_name' => $data['last_name'],
                    'name' => $data['first_name'].' '.$data['last_name'],
                    'barangay' => $data['barangay'], 'sitio' => $data['sitio'],
                    'address' => $data['sitio'].', '.$data['barangay'],
                    'phone' => $data['phone'], 'email' => $data['email'], 'password' => $data['password'],
                    'role' => 'resident', 'account_status' => 'pending', 'verification_status' => 'pending',
                    'national_id_path' => $files['national_id_front'], 'national_id_back_path' => $files['national_id_back'],
                ]);
                return $verification->start($resident);
            });
        } catch (\Throwable $error) {
            Storage::delete(array_values($files));
            if ($error instanceof ValidationException) throw $error;
            report($error);
            return response()->json(['message' => 'Registration could not be completed or the confirmation email could not be sent. Please try again.'], 503);
        }
        return response()->json($challenge, 202);
    }

    public function verifyRegistrationEmail(Request $request, RegistrationEmailVerification $verification)
    {
        $data = $request->validate([
            'confirmation_token' => ['required', 'string', 'size:64', 'alpha_num:ascii'],
        ]);
        $resident = $verification->verify($data['confirmation_token']);
        return response()->json([
            'status' => 'pending',
            'registration_id' => $resident->id,
            'message' => 'Email verified. Your registration has been sent to the Barangay Admin for review. You can sign in only after admin approval.',
        ]);
    }

    public function registrationStatus(User $resident)
    {
        abort_unless($resident->role === 'resident', 404);
        return response()->json([
            'email_confirmed' => $resident->email_verified_at !== null,
            'account_status' => $resident->account_status,
        ])->header('Cache-Control', 'no-store, private');
    }

    public function resendRegistrationEmail(Request $request, RegistrationEmailVerification $verification)
    {
        $data = $request->validate(['registration_token' => ['required', 'string', 'size:64', 'alpha_num:ascii']]);
        return $this->sendRegistrationEmail($verification, $data['registration_token']);
    }

    public function changeRegistrationEmail(Request $request, RegistrationEmailVerification $verification)
    {
        if (is_string($request->input('email'))) $request->merge(['email' => Str::lower(trim($request->input('email')))]);
        $data = $request->validate([
            'registration_token' => ['required', 'string', 'size:64', 'alpha_num:ascii'],
            'email' => ['required', 'email', 'max:255', 'regex:'.self::REGISTRATION_EMAIL_PATTERN],
        ], [
            'email.email' => 'Enter a valid Gmail address (e.g. yourname@gmail.com).',
            'email.regex' => 'Registration requires a valid email address ending in @gmail.com.',
        ]);
        return $this->sendRegistrationEmail($verification, $data['registration_token'], $data['email']);
    }

    private function sendRegistrationEmail(RegistrationEmailVerification $verification, string $token, ?string $email = null)
    {
        try { return response()->json($verification->resend($token, $email)); }
        catch (ValidationException $error) { throw $error; }
        catch (\Throwable $error) {
            report($error);
            return response()->json(['message' => 'Confirmation email could not be sent. Please try again.'], 503);
        }
    }

    public function login(Request $request, RegistrationEmailVerification $verification)
    {
        $credentials = $request->validate(['email' => ['required', 'email']]);
        $credentials += $request->validate(['password' => ['required', 'string']]);

        $user = User::where('email', $credentials['email'])->first();
        // Enforce exact casing even when the database uses a case-insensitive collation.
        if (! $user || $user->email !== $credentials['email'] || ! Hash::check($credentials['password'], $user->password)) {
            throw ValidationException::withMessages(['email' => 'Invalid email or password.']);
        }

        if ($user->role === 'resident' && $user->account_status === 'pending' && $user->email_verified_at === null) {
            try { $challenge = $verification->start($user); }
            catch (ValidationException $error) { throw $error; }
            catch (\Throwable $error) {
                report($error);
                return response()->json(['message' => 'Email verification could not be started. Please try again.'], 503);
            }
            return response()->json(array_merge($challenge, ['registration_status' => 'email_verification_required']), 422);
        }
        if ($user->account_status === 'pending') {
            return response()->json(['registration_status' => 'pending', 'message' => 'Your registration is Pending. The Barangay Admin has not approved your account yet. Please wait for the review.', 'errors' => ['email' => ['Your registration is Pending. The Barangay Admin has not approved your account yet. Please wait for the review.']]], 422);
        }
        if ($user->account_status === 'rejected') {
            return response()->json(['registration_status' => 'rejected', 'message' => 'Your registration was Rejected. Please contact the Barangay Admin for details.', 'errors' => ['email' => ['Your registration was Rejected. Please contact the Barangay Admin for details.']]], 422);
        }
        if ($user->account_status !== 'active') {
            return response()->json(['registration_status' => 'deactivated', 'message' => 'This account is deactivated. Contact the Barangay Admin.', 'errors' => ['email' => ['This account is deactivated. Contact the Barangay Admin.']]], 422);
        }

        Auth::login($user);
        $request->session()->regenerate();
        $request->session()->put('auth_last_activity', now()->timestamp);

        return response()->json(['user' => $user->only(['id', 'name', 'email', 'role']), 'redirect' => $user->isAdmin() ? '/admin' : '/dashboard']);
    }

    public function logout(Request $request)
    {
        Auth::logout();
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return response()->json(['redirect' => '/login']);
    }

}
