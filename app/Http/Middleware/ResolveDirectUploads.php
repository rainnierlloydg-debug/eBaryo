<?php

namespace App\Http\Middleware;

use App\Services\DirectUploads;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Storage;

class ResolveDirectUploads
{
    public function handle(Request $request, Closure $next)
    {
        if (! $request->exists('_remote_uploads') && ! $request->exists('_remote_content')) return $next($request);
        abort_unless(config('deployment.direct_uploads'), 422, 'Direct uploads are not enabled.');
        abort_unless(in_array($request->method(), ['POST', 'PUT', 'PATCH'], true), 405);
        $temporary = []; $objects = [];
        $route = '/'.ltrim(substr($request->path(), strlen('api/')), '/');
        try {
            $items = $request->input('_remote_uploads', '[]');
            if (is_string($items)) $items = json_decode($items, true, 16, JSON_THROW_ON_ERROR);
            abort_unless(is_array($items) && count($items) <= 10, 422, 'Too many uploads.');
            if ($request->exists('_remote_content')) $items[] = ['field' => 'content', 'token' => $request->input('_remote_content')];
            $files = $request->files->all();
            foreach ($items as $item) {
                abort_unless(is_array($item) && is_string($item['token'] ?? null) && preg_match('/\A[A-Za-z0-9]{64}\z/', $item['token']) && is_string($item['field'] ?? null), 422, 'Invalid upload reference.');
                $key = 'direct-upload:'.hash('sha256', $item['token']);
                $ticket = Cache::lock($key.':claim', 10)->block(3, function () use ($key, $request, $route, $item) {
                    $ticket = Cache::get($key);
                    abort_unless($ticket && hash_equals($ticket['owner'], app(DirectUploads::class)->owner($request)) && $ticket['route'] === $route && $ticket['field'] === $item['field'], 422, 'Upload expired or does not belong to this request.');
                    Cache::forget($key);
                    return $ticket;
                });
                $disk = Storage::disk($ticket['disk']);
                $objects[] = [$disk, $ticket['path']];
                abort_unless($disk->exists($ticket['path']) && $disk->size($ticket['path']) === $ticket['size'], 422, 'Uploaded file is missing or incomplete.');
                $path = tempnam(sys_get_temp_dir(), 'ebaryo-upload-');
                abort_if($path === false, 503, 'Unable to prepare upload.');
                $temporary[] = $path;
                $source = $disk->readStream($ticket['path']); $target = fopen($path, 'wb');
                try {
                    abort_unless(is_resource($source) && is_resource($target), 503, 'Unable to read upload.');
                    $copied = stream_copy_to_stream($source, $target, $ticket['size'] + 1);
                    abort_unless($copied === $ticket['size'], 422, 'Uploaded file has changed.');
                } finally {
                    if (is_resource($source)) fclose($source);
                    if (is_resource($target)) fclose($target);
                }
                if (in_array($item['field'], ['content', 'layout_html'], true)) {
                    $request->merge([$item['field'] => file_get_contents($path)]);
                    continue;
                }
                $parts = preg_split('/\[|\]/', $item['field'], -1, PREG_SPLIT_NO_EMPTY);
                if (str_ends_with($item['field'], '[]')) {
                    $parent = implode('.', $parts);
                    $parts[] = count(Arr::get($files, $parent, []));
                }
                Arr::set($files, implode('.', $parts), new UploadedFile($path, $ticket['name'], null, UPLOAD_ERR_OK, true));
            }
            $request->files->replace($files);
            $request->offsetUnset('_remote_uploads'); $request->offsetUnset('_remote_content');
            // A previous middleware may have cached allFiles(); create a fresh converted-file bag.
            $resolved = Request::createFrom($request);
            app()->instance('request', $resolved);
            return $next($resolved);
        } catch (\JsonException) {
            abort(422, 'Invalid upload references.');
        } finally {
            foreach ($temporary as $path) @unlink($path);
            foreach ($objects as [$disk, $path]) {
                try { $disk->delete($path); } catch (\Throwable $error) { report($error); }
            }
        }
    }
}
