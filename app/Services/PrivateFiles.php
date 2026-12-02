<?php

namespace App\Services;

use Illuminate\Http\RedirectResponse;
use Illuminate\Support\Facades\Storage;
use RuntimeException;

class PrivateFiles
{
    public function localCopy(string $path): array
    {
        if (config('filesystems.disks.'.config('filesystems.default').'.driver') === 'local') {
            return ['path' => Storage::path($path), 'temporary' => false];
        }

        $temporary = tempnam(sys_get_temp_dir(), 'ebaryo-word-');
        if ($temporary === false) {
            throw new RuntimeException('Unable to read the private document.');
        }
        $source = null; $target = null; $failed = false;
        try {
            $source = Storage::readStream($path);
            $target = fopen($temporary, 'wb');
            if (! is_resource($source) || ! is_resource($target) || stream_copy_to_stream($source, $target) === false) {
                throw new RuntimeException('Unable to prepare the private document.');
            }
        } catch (\Throwable $error) {
            $failed = true;
            throw $error;
        } finally {
            if (is_resource($source)) fclose($source);
            if (is_resource($target)) fclose($target);
            if ($failed) @unlink($temporary);
        }

        return ['path' => $temporary, 'temporary' => true];
    }

    public function redirectIfLarge(string $path): ?RedirectResponse
    {
        if (! config('deployment.direct_uploads') || Storage::size($path) <= 3 * 1024 * 1024) {
            return null;
        }

        return redirect()->away(Storage::temporaryUrl($path, now()->addMinutes(2)))
            ->header('Cache-Control', 'private, no-store');
    }
}
