<?php

namespace App\Http\Controllers;

use App\Models\Document;
use App\Models\DocumentRequest;
use App\Models\RequestTimeline;
use App\Models\ResidentNotification;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class RequestController extends Controller
{
    public function dashboard(Request $request)
    {
        $requests = $request->user()->documentRequests();

        return response()->json([
            'total_requests' => (clone $requests)->count(),
            'unread_notifications' => $request->user()->residentNotifications()->whereNull('read_at')->count(),
            'pending' => (clone $requests)->whereIn('status', ['Pending'])->count(),
            'approved' => (clone $requests)->where('status', 'Accept')->count(),
            'ready_for_pickup' => (clone $requests)->where('status', 'Ready to Pickup')->count(),
            'completed' => (clone $requests)->where('status', 'Paid')->count(),
            'recent_requests' => (clone $requests)->latest()->limit(5)->get(),
        ]);
    }

    public function documents(Request $request)
    {
        $documents = Document::withExists(['templates', 'templates as word_template_exists' => fn ($query) => $query->whereNotNull('uploaded_path')])
            ->where('is_active', true)
            ->when($request->string('search')->trim()->isNotEmpty(), function ($query) use ($request): void {
                $search = $request->string('search')->trim()->toString();
                $query->where('name', 'like', "%{$search}%");
            })
            ->orderBy('name')
            ->get();

        return response()->json($documents);
    }

    public function documentTemplate(Request $request, Document $document)
    {
        abort_unless($document->is_active, 404);
        $template = $document->templates()->orderByDesc('id')->firstOrFail();
        if ($request->boolean('download')) {
            abort_unless($template->uploaded_path, 404);
            if ($redirect = app(\App\Services\PrivateFiles::class)->redirectIfLarge($template->uploaded_path)) return $redirect;
            return Storage::download($template->uploaded_path, $template->name, ['Cache-Control' => 'private, no-store']);
        }
        if ($request->boolean('preview')) {
            return response()->json([
                'content' => $template->body,
                'word_template_url' => $template->needsWordLayoutRendering()
                    ? "/api/documents/{$document->id}/template?download=1" : null,
            ])->header('Cache-Control', 'private, no-store');
        }
        return response($template->body)->header('Content-Type', 'text/html; charset=UTF-8')
            ->header('Cache-Control', 'private, no-store')
            ->header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
    }
    public function index(Request $request)
    {
        return response()->json($request->user()->documentRequests()
            ->with(['uploads', 'timeline.actor:id,name,role'])
            ->latest()->paginate(20));
    }

    public function store(Request $request)
    {
        $data = $request->validate([
            'document_id' => ['required', 'integer', 'exists:documents,id'],
            'purpose' => ['required', 'string', 'max:500'],
            'additional_information' => ['required', 'array'],
            'additional_information.note' => ['required', 'string', 'max:1000'],
            'additional_information.*' => ['nullable', 'string', 'max:1000'],
            'requirements' => ['sometimes', 'array', 'max:10'],
            'requirements.*' => ['array', 'max:5'],
            'requirements.*.*' => ['required', 'file', 'mimes:doc,docx,jpg,jpeg,png,webp', 'extensions:doc,docx,jpg,jpeg,png,webp', 'max:2048'],
        ]);

        $document = Document::query()->whereKey($data['document_id'])->where('is_active', true)->firstOrFail();
        $requirements = array_values($document->requirements ?: ['Supporting documents']);
        $uploads = $request->file('requirements', []);
        $fileCount = 0;
        $totalSize = 0;
        foreach ($uploads as $index => $files) {
            if (! ctype_digit((string) $index) || ! array_key_exists((int) $index, $requirements)) {
                throw ValidationException::withMessages(['requirements' => 'Choose a listed requirement for each attachment.']);
            }
            $fileCount += count($files);
            foreach ($files as $file) $totalSize += $file->getSize();
        }
        if ($fileCount > 10 || $totalSize > 6 * 1024 * 1024) {
            throw ValidationException::withMessages(['requirements' => 'Upload up to 10 files, with a combined size of 6 MB or less.']);
        }
        $storedPaths = [];
        try {
            $record = DB::transaction(function () use ($request, $data, $document, $uploads, $requirements, &$storedPaths) {
                $record = DocumentRequest::create([
                    'tracking_number' => (string) Str::uuid(),
                    'user_id' => $request->user()->id,
                    'document_id' => $document->id,
                    'document_snapshot' => array_merge($document->only(['name', 'description', 'purpose', 'fee']), ['requirements' => $requirements, 'template_id' => $document->templates()->orderByDesc('id')->value('id')]),
                    'resident_snapshot' => $request->user()->only(['name', 'address', 'email']),
                    'purpose' => $data['purpose'],
                    'additional_information' => $data['additional_information'] ?? [],
                    'status' => 'Pending',
                    'fee' => $document->fee,
                    'payment_status' => 'Unpaid',
                    'submitted_at' => now(),
                ]);
                $format = DB::table('system_settings')->where('key', 'document_number_format')->value('value');
                $trackingNumber = $format
                    ? strtr($format, ['{year}' => now()->format('Y'), '{id}' => str_pad((string) $record->id, 6, '0', STR_PAD_LEFT)])
                    : sprintf('BRGY-%s-%06d', now()->format('Y'), $record->id);
                $record->update(['tracking_number' => $trackingNumber]);

                foreach ($uploads as $index => $files) {
                    foreach ($files as $file) {
                        $path = $file->store('requirements');
                        if (! $path) throw new \RuntimeException('Unable to store a requirement attachment.');
                        $storedPaths[] = $path;
                        $record->uploads()->create([
                            'requirement_name' => count($requirements) === 1 ? $requirements[0] : 'Supporting documents',
                            'file_path' => $path,
                            'original_name' => $file->getClientOriginalName(),
                            'mime_type' => $file->getMimeType(),
                        ]);
                    }
                }

                $record->timeline()->create([
                    'actor_id' => $request->user()->id,
                    'status' => 'Pending',
                    'note' => 'Request submitted by resident.',
                ]);
                ResidentNotification::create([
                    'user_id' => $request->user()->id,
                    'title' => 'Request submitted',
                    'message' => "Your {$document->name} request {$record->tracking_number} has been submitted.",
                ]);

                return $record->load(['uploads', 'timeline']);
            });
        } catch (\Throwable $error) {
            Storage::delete($storedPaths);
            throw $error;
        }

        return response()->json($record, 201);
    }

    public function cancel(Request $request, DocumentRequest $documentRequest)
    {
        abort_unless($documentRequest->user_id === $request->user()->id, 404);
        abort(422, 'Request cancellation is unavailable. Please contact the barangay office.');
    }

    public function resubmit(Request $request, DocumentRequest $documentRequest)
    {
        abort_unless($documentRequest->user_id === $request->user()->id, 404);
        abort(422, 'Please submit a new request instead.');
    }

    public function notifications(Request $request)
    {
        return response()->json($request->user()->residentNotifications()
            ->when($request->boolean('unread'), fn ($query) => $query->whereNull('read_at'))
            ->latest()->paginate(30));
    }

    public function unreadNotificationCount(Request $request)
    {
        return response()->json(['count' => $request->user()->residentNotifications()->whereNull('read_at')->count()]);
    }
    public function markNotificationRead(Request $request, ResidentNotification $notification)
    {
        abort_unless($notification->user_id === $request->user()->id, 404);
        $notification->update(['read_at' => now()]);

        return response()->json($notification);
    }

    public function notificationDocument(Request $request, ResidentNotification $notification, int $index)
    {
        abort_unless($request->user()->isAdmin() || $notification->user_id === $request->user()->id, 404);
        $file = $notification->attachments[$index] ?? null;
        abort_unless($file && Storage::exists($file['path']), 404);

        if ($redirect = app(\App\Services\PrivateFiles::class)->redirectIfLarge($file['path'])) return $redirect;
        return Storage::download($file['path'], $file['name']);
    }

    public function markAllNotificationsRead(Request $request)
    {
        $request->user()->residentNotifications()->whereNull('read_at')->update(['read_at' => now()]);

        return response()->json(['message' => 'All notifications marked as read.']);
    }

    public function upload(Request $request, int $uploadId)
    {
        $upload = DB::table('requirement_uploads')->where('id', $uploadId)->first();
        abort_unless($upload, 404);
        $documentRequest = DocumentRequest::findOrFail($upload->document_request_id);
        abort_unless($request->user()->isAdmin() || $documentRequest->user_id === $request->user()->id, 404);
        abort_unless(Storage::exists($upload->file_path), 404);

        if ($request->boolean('preview')) {
            if ($redirect = app(\App\Services\PrivateFiles::class)->redirectIfLarge($upload->file_path)) return $redirect;
            $extension = strtolower(pathinfo($upload->original_name, PATHINFO_EXTENSION));
            $copy = in_array($extension, ['doc', 'docx'], true) ? app(\App\Services\PrivateFiles::class)->localCopy($upload->file_path) : null;
            try {
            if (in_array($extension, ['doc', 'docx'], true)) {
                $zip = new \ZipArchive;
                if ($zip->open($copy['path']) === true) {
                    $isDocx = $zip->locateName('word/document.xml') !== false;
                    $zip->close();
                    if ($isDocx) {
                        return Storage::response($upload->file_path, $upload->original_name, [
                            'Content-Type' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                            'Cache-Control' => 'private, no-store',
                            'X-Content-Type-Options' => 'nosniff',
                        ], 'inline');
                    }
                }
            }
            if ($extension === 'doc') {
                try {
                    $word = \PhpOffice\PhpWord\IOFactory::load($copy['path'], 'MsDoc');
                    $html = \PhpOffice\PhpWord\IOFactory::createWriter($word, 'HTML')->getContent();
                } catch (\Throwable $error) {
                    abort(422, 'Unable to preview this Word file. You can download the original instead.');
                }
                return response($html)->header('Content-Type', 'text/html; charset=UTF-8')
                    ->header('Cache-Control', 'private, no-store')
                    ->header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")
                    ->header('X-Content-Type-Options', 'nosniff');
            }
            abort_unless(in_array($upload->mime_type, ['image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], true), 415);
            return Storage::response($upload->file_path, $upload->original_name, [
                'Content-Type' => $upload->mime_type,
                'Cache-Control' => 'private, no-store',
                'X-Content-Type-Options' => 'nosniff',
                'Content-Security-Policy' => "sandbox; default-src 'none'",
            ], 'inline');
            } finally { if ($copy && $copy['temporary']) @unlink($copy['path']); }
        }

        if ($redirect = app(\App\Services\PrivateFiles::class)->redirectIfLarge($upload->file_path)) return $redirect;
        return Storage::download($upload->file_path, $upload->original_name);
    }
}
