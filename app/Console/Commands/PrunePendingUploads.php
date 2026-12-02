<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\Storage;

class PrunePendingUploads extends Command
{
    protected $signature = 'uploads:prune {--hours=24}';
    protected $description = 'Remove abandoned temporary direct-upload objects';

    public function handle(): int
    {
        if (! config('deployment.direct_uploads')) return self::SUCCESS;
        $cutoff = now()->subHours(max(1, (int) $this->option('hours')))->timestamp;
        $count = 0;
        foreach (Storage::files('pending-uploads') as $path) {
            if (str_starts_with($path, 'pending-uploads/') && Storage::lastModified($path) < $cutoff) {
                Storage::delete($path);
                $count++;
            }
        }
        $this->info("Removed {$count} abandoned uploads.");
        return self::SUCCESS;
    }
}
