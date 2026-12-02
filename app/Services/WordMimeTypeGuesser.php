<?php

namespace App\Services;

use Symfony\Component\Mime\MimeTypeGuesserInterface;
use ZipArchive;

class WordMimeTypeGuesser implements MimeTypeGuesserInterface
{
    public function isGuesserSupported(): bool
    {
        return class_exists(ZipArchive::class);
    }

    public function guessMimeType(string $path): ?string
    {
        if (! $this->isGuesserSupported() || ! is_file($path) || ! is_readable($path)) return null;
        // Some Linux magic databases classify valid OOXML documents as ZIP.
        // Detect the Word package itself, including when direct uploads use a temporary filename.
        $stream = fopen($path, 'rb');
        if ($stream === false) return null;
        try { $signature = fread($stream, 4); } finally { fclose($stream); }
        if ($signature !== "PK\x03\x04") return null;
        $archive = new ZipArchive;
        if ($archive->open($path) !== true) return null;
        try {
            return $archive->locateName('[Content_Types].xml') !== false
                && $archive->locateName('_rels/.rels') !== false
                && $archive->locateName('word/document.xml') !== false
                ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : null;
        } finally { $archive->close(); }
    }
}
