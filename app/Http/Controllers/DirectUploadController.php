<?php

namespace App\Http\Controllers;

use App\Services\DirectUploads;
use Illuminate\Http\Request;

class DirectUploadController extends Controller
{
    public function __invoke(Request $request, DirectUploads $uploads)
    {
        abort_unless(config('deployment.direct_uploads'), 404);
        $data = $request->validate([
            'route' => ['required', 'string', 'max:200'],
            'field' => ['required', 'string', 'max:150'],
            'name' => ['required', 'string', 'max:255', 'regex:/\A[^\x00-\x1f\\\\\/]+\z/u'],
            'type' => ['required', 'string', 'max:150', 'regex:#\A[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+\z#'],
            'size' => ['required', 'integer', 'min:1', 'max:10485760'],
        ]);

        return response()->json($uploads->issue($request, $data))->header('Cache-Control', 'no-store');
    }
}
