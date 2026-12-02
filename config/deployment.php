<?php

return [
    'direct_uploads' => (bool) env('DIRECT_UPLOADS', false),
    'upload_lifetime' => 600,
    'cron_secret' => env('CRON_SECRET'),
];
