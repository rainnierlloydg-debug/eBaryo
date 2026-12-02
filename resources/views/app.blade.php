<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="csrf-token" content="{{ csrf_token() }}">
    <meta name="direct-uploads" content="{{ config('deployment.direct_uploads') ? 'enabled' : 'disabled' }}">
    <title>eBaryo | Barangay Services</title>
    <link rel="icon" type="image/svg+xml" sizes="any" href="{{ asset('favicon.svg') }}?v=2">
    @viteReactRefresh
    @vite(['resources/css/app.css', 'resources/js/app.jsx', 'resources/css/interface.css', 'resources/css/modern.css'])
</head>
<body>
    @auth
        @php
            $bootstrapUser = array_merge(
                auth()->user()->only(['id', 'name', 'email', 'address', 'phone', 'role', 'account_status', 'verification_status']),
                ['profile_photo_url' => auth()->user()->profile_photo_url]
            );
        @endphp
        <script type="application/json" id="app-bootstrap">@json($bootstrapUser)</script>
    @endauth
    <div id="app"><div class="boot" role="status">Loading System</div></div>
</body>
</html>
