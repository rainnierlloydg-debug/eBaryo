<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;

class ScheduledMaintenanceController extends Controller
{
    public function __invoke(Request $request)
    {
        $secret = config('deployment.cron_secret');
        abort_unless(is_string($secret) && strlen($secret) >= 32, 503);
        abort_unless(hash_equals('Bearer '.$secret, $request->header('Authorization', '')), 403);
        Artisan::call('schedule:run', ['--no-interaction' => true]);

        return response()->json(['ok' => true])->header('Cache-Control', 'no-store');
    }
}
