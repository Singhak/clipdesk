<?php
declare(strict_types=1);

// Issues a license key by hand (no payment): gifts, support replacements, reviewers, testing.
//
// Usage (hPanel SSH, from the server/ folder):
//   php bin/issue.php --email=friend@example.com --plan=lifetime
//   php bin/issue.php --email=tester@example.com --plan=monthly --days=7 --send
//
// Options:
//   --email=   required, who the key belongs to (used by resend.php and support lookups)
//   --plan=    monthly | lifetime   (default lifetime)
//   --days=    override the expiry for a monthly key, e.g. 7 for a one-week test
//   --devices= max devices (default from config)
//   --send     also email the key to --email
//   --note=    free text saved in the audit log
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/../lib/bootstrap.php';
require __DIR__ . '/../lib/licenses.php';

$opt = getopt('', ['email:', 'plan::', 'days::', 'devices::', 'note::', 'send']);
$email = strtolower(trim((string)($opt['email'] ?? '')));
$plan = (string)($opt['plan'] ?? 'lifetime');

if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
    fwrite(STDERR, "Error: --email=<address> is required and must be valid.\n");
    exit(1);
}
if (!in_array($plan, ['monthly', 'lifetime'], true)) {
    fwrite(STDERR, "Error: --plan must be monthly or lifetime.\n");
    exit(1);
}

$days = isset($opt['days']) ? (int)$opt['days'] : (config()['plans'][$plan]['days'] ?? null);
if ($plan === 'monthly' && ($days === null || $days < 1)) {
    fwrite(STDERR, "Error: monthly keys need a positive --days.\n");
    exit(1);
}
if ($plan === 'lifetime') {
    $days = null;
}
$devices = isset($opt['devices']) ? max(1, (int)$opt['devices']) : (int)config()['max_devices'];
$expires = $days === null ? null : gmdate('Y-m-d H:i:s', time() + $days * 86400);

$key = generate_license_key();
db()->prepare('INSERT INTO licenses (license_key, email, plan, expires_at, max_devices) VALUES (?, ?, ?, ?, ?)')
    ->execute([$key, $email, $plan, $expires, $devices]);
log_license_event($key, 'issued', null, null, substr('manual' . (isset($opt['note']) ? ': ' . $opt['note'] : ''), 0, 255));

echo "\nLicense key : $key\n";
echo "Email       : $email\n";
echo "Plan        : $plan\n";
echo 'Expires     : ' . ($expires ?? 'never') . " (UTC)\n";
echo "Max devices : $devices\n\n";

if (isset($opt['send'])) {
    send_license_email($email, $key, $plan);
    echo "Email sent (check server logs if it doesn't arrive).\n";
}
