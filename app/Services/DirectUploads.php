<?php

namespace App\Services;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class DirectUploads
{
    public function owner(Request $request): string
    {
        return hash('sha256', $request->session()->getId().'|'.($request->user()?->id ?? 'guest'));
    }

    public function policy(Request $request, string $route, string $field): array
    {
        if ($route === '/register' && in_array($field, ['national_id_front', 'national_id_back'], true)) {
            return ['max' => 8192 * 1024, 'extensions' => ['jpg', 'jpeg', 'png']];
        }

        abort_unless($request->user()?->account_status === 'active', 403);
        if ($route === '/requests' && preg_match('/\Arequirements\[\d+\]\[\d*\]\z/', $field)) {
            return ['max' => 2048 * 1024, 'extensions' => ['doc', 'docx', 'jpg', 'jpeg', 'png', 'webp']];
        }
        if ($route === '/profile' && $field === 'photo' && ! $request->user()->isAdmin()) {
            return ['max' => 2048 * 1024, 'extensions' => ['jpg', 'jpeg', 'png', 'webp']];
        }

        abort_unless($request->user()->isAdmin(), 403);
        if (preg_match('#\A/admin/documents/\d+/template\z#', $route) && $field === 'template') {
            return ['max' => 10240 * 1024, 'extensions' => ['docx']];
        }
        if (preg_match('#\A/admin/documents/\d+/template\z#', $route) && $field === 'layout_html') {
            return ['max' => 5000000, 'extensions' => ['html']];
        }
        if ($route === '/admin/notifications' && preg_match('/\Adocuments\[\d*\]\z/', $field)) {
            return ['max' => 10240 * 1024, 'extensions' => ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png']];
        }
        if (preg_match('#\A/admin/(?:documents/\d+/template-draft|requests/\d+/document-draft)\z#', $route) && $field === 'content') {
            return ['max' => 5000000, 'extensions' => ['html']];
        }
        abort(422, 'This upload field is not supported.');
    }

    public function issue(Request $request, array $data): array
    {
        $policy = $this->policy($request, $data['route'], $data['field']);
        $extension = strtolower(pathinfo($data['name'], PATHINFO_EXTENSION));
        abort_unless(in_array($extension, $policy['extensions'], true) && $data['size'] > 0 && $data['size'] <= $policy['max'], 422, 'Unsupported file type or size.');
        $token = Str::random(64);
        $path = 'pending-uploads/'.Str::uuid().'.'.$extension;
        $expires = now()->addSeconds(config('deployment.upload_lifetime'));
        $signed = Storage::temporaryUploadUrl($path, $expires, ['ContentType' => $data['type'], 'ContentLength' => $data['size']]);
        // The token only authorizes one server-side attachment in the originating session.
        Cache::put('direct-upload:'.hash('sha256', $token), [
            ...$data, 'path' => $path, 'owner' => $this->owner($request), 'disk' => config('filesystems.default'),
        ], $expires);

        return ['token' => $token, 'url' => $signed['url'], 'headers' => $signed['headers']];
    }
}
