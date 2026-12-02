<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>eBaryo registration update</title></head>
<body style="font-family:Arial,sans-serif;color:#20382f;line-height:1.6">
    <h1>Your registration was not approved</h1>
    <p>Hello {{ $residentName }},</p>
    <p>The Barangay Admin reviewed and rejected your eBaryo registration.</p>
    <p><strong>Reason from the admin:</strong></p>
    <p style="white-space:pre-line;padding:16px;background:#f2f6f3;border-radius:8px">{{ $reason }}</p>
    <p>This registration has been removed, and you cannot sign in using this account.</p>
    <p>You may register again after correcting the details stated above. For questions, contact the Barangay Admin.</p>
    <p>eBaryo</p>
</body>
</html>
