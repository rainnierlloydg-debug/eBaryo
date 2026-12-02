<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Confirm your eBaryo registration</title></head>
<body style="font-family:Arial,sans-serif;color:#20382f;line-height:1.6">
    <h1>Did you register for eBaryo?</h1>
    <p>If this was you, confirm your email address using the button below.</p>
    <p><a href="{{ $confirmationUrl }}" target="_blank" style="display:inline-block;padding:14px 24px;background:#12785e;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Yes, this is me</a></p>
    <p>The link expires in <strong>10 minutes</strong> and can be used only once.</p>
    <p>After you confirm, your registration will be sent to the Barangay Admin for review. You can sign in only after admin approval.</p>
    <p>If you did not register, ignore this email. No account will be approved through this email alone.</p>
    <p>If the button does not work, open this link: <a href="{{ $confirmationUrl }}" target="_blank">{{ $confirmationUrl }}</a></p>
</body>
</html>
