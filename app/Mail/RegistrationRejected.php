<?php

namespace App\Mail;

use Illuminate\Mail\Mailable;

class RegistrationRejected extends Mailable
{
    public function __construct(public string $residentName, public string $reason) {}

    public function build(): static
    {
        return $this->subject('eBaryo registration update: Not approved')
            ->view('emails.registration-rejected');
    }
}
