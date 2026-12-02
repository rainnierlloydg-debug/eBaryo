<?php

namespace App\Mail;

use Illuminate\Mail\Mailable;

class RegistrationEmailConfirmation extends Mailable
{
    public function __construct(public string $confirmationUrl) {}

    public function build(): static
    {
        return $this->subject('Is this you? Confirm your eBaryo registration')
            ->view('emails.registration-email-confirmation');
    }
}
