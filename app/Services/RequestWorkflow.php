<?php

namespace App\Services;

use App\Models\DocumentRequest;
use App\Models\CashPayment;
use App\Models\ResidentNotification;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class RequestWorkflow
{
    public const STATUSES = ['Pending', 'Accept', 'Reject', 'Cancel', 'Ready to Pickup', 'Paid'];

    private const TRANSITIONS = [
        'Pending' => ['Accept', 'Reject'],
        'Accept' => ['Cancel', 'Ready to Pickup'],
        'Reject' => ['Pending'],
        'Ready to Pickup' => ['Paid'],
    ];

    public function transition(DocumentRequest $record, User $actor, string $next, array $details = []): DocumentRequest
    {
        return DB::transaction(function () use ($record, $actor, $next, $details): DocumentRequest {
            $record = DocumentRequest::whereKey($record->id)->lockForUpdate()->firstOrFail();
            if (! in_array($next, self::TRANSITIONS[$record->status] ?? [], true)) {
                throw ValidationException::withMessages(['status' => "The request cannot move from {$record->status} to {$next}."]);
            }
            if ($next === 'Reject' && blank($details['reason'] ?? null)) {
                throw ValidationException::withMessages(['reason' => 'A rejection reason is required.']);
            }
            if ($next === 'Cancel' && blank($details['reason'] ?? null)) {
                throw ValidationException::withMessages(['reason' => 'A cancellation reason is required.']);
            }
            if ($next === 'Paid' && $record->payment_status !== 'Paid' && (float) $record->fee > 0
                && (blank($details['amount_paid'] ?? null) || blank($details['paid_at'] ?? null))) {
                throw ValidationException::withMessages(['amount_paid' => 'Enter the amount received and payment date before marking this request Paid.']);
            }

            $updates = ['status' => $next];
            if ($next === 'Reject') $updates['rejection_reason'] = $details['reason'];
            if ($next === 'Cancel') $updates['cancellation_reason'] = $details['reason'];
            if ($next === 'Pending') $updates['rejection_reason'] = null;
            if ($next === 'Ready to Pickup') $updates['pickup_deadline'] = now()->addDays(3);
            if ($next === 'Paid') {
                if (filled($details['amount_paid'] ?? null) && $record->payment_status !== 'Paid') {
                    CashPayment::create([
                        'document_request_id' => $record->id, 'recorded_by' => $actor->id,
                        'amount_paid' => $details['amount_paid'], 'paid_at' => $details['paid_at'],
                    ]);
                }
                $updates['payment_status'] = 'Paid';
            }
            $record->update($updates);
            $record->timeline()->create([
                'actor_id' => $actor->id, 'status' => $next,
                'note' => in_array($next, ['Reject', 'Cancel'], true) ? $details['reason'] : null,
            ]);
            ResidentNotification::create([
                'user_id' => $record->user_id,
                'title' => "Request {$next}",
                'message' => match ($next) {
                    'Accept' => "Your request {$record->tracking_number} has been accepted.",
                    'Reject' => "Your request {$record->tracking_number} was rejected: {$details['reason']}",
                    'Cancel' => "Your request {$record->tracking_number} was cancelled: {$details['reason']}",
                    'Ready to Pickup' => "Your document {$record->tracking_number} is ready to pick up at the Barangay Hall.",
                    'Paid' => "Payment for your request {$record->tracking_number} has been confirmed.",
                    default => "Your request {$record->tracking_number} is pending review.",
                },
                'priority' => 'normal',
            ]);
            return $record->fresh();
        });
    }
}
