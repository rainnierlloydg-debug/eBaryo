<?php

namespace App\Mail;

use Illuminate\Mail\Mailable;

class PasswordResetOtp extends Mailable
{
    public function __construct(public string $otp) {}

    public function build(): static
    {
        return $this->subject('Your eBaryo password reset code')
            ->view('emails.password-reset-otp');
    }
}
