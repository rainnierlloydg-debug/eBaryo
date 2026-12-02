<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\AbstractTransport;

class HttpsMailTransport extends AbstractTransport
{
    public function __construct(private array $smtp, private string $url, private string $token)
    {
        parent::__construct();
    }

    protected function doSend(SentMessage $message): void
    {
        if (! str_starts_with($this->url, 'https://') || $this->token === '') {
            throw new TransportException('Secure email delivery is not configured.');
        }
        $envelope = $message->getEnvelope();
        try {
            $response = Http::withToken($this->token)->acceptJson()->connectTimeout(5)->timeout(25)
                ->post($this->url, [
                    'username' => $this->smtp['username'] ?? '',
                    'password' => $this->smtp['password'] ?? '',
                    'from' => $envelope->getSender()->getAddress(),
                    'to' => array_map(fn ($address) => $address->getAddress(), $envelope->getRecipients()),
                    'raw' => base64_encode($message->toString()),
                ]);
        } catch (\Throwable) {
            // Keep HTTP request bodies and server credentials out of exception logs.
            throw new TransportException('Email delivery could not connect. Please try again later.');
        }
        if (! $response->successful() || $response->json('sent') !== true) {
            throw new TransportException('Email delivery was not confirmed. Please try again later.');
        }
    }

    public function __toString(): string
    {
        return 'https-mail';
    }
}
