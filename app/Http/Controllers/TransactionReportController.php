<?php

namespace App\Http\Controllers;

use App\Models\CashPayment;
use App\Models\DocumentRequest;
use App\Services\RequestWorkflow;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class TransactionReportController extends Controller
{
    private function records(Request $request): Builder
    {
        $filters = $request->validate([
            'from' => ['nullable', 'date_format:Y-m-d'],
            'to' => ['nullable', 'date_format:Y-m-d', Rule::when($request->filled('from'), 'after_or_equal:from')],
            'status' => ['nullable', Rule::in(RequestWorkflow::STATUSES)],
            'payment_status' => ['nullable', Rule::in(['Paid', 'Unpaid'])],
            'document_id' => ['nullable', 'integer', 'min:1'],
        ]);

        return DocumentRequest::query()
            ->when($filters['from'] ?? null, fn ($query, $date) => $query->where('submitted_at', '>=', $date.' 00:00:00'))
            ->when($filters['to'] ?? null, fn ($query, $date) => $query->where('submitted_at', '<', \Carbon\Carbon::parse($date)->addDay()->toDateString().' 00:00:00'))
            ->when($filters['status'] ?? null, fn ($query, $status) => $query->where('status', $status))
            ->when($filters['payment_status'] ?? null, fn ($query, $status) => $query->where('payment_status', $status))
            ->when($filters['document_id'] ?? null, fn ($query, $id) => $query->where('document_id', $id));
    }

    public function index(Request $request)
    {
        $query = $this->records($request);
        $payments = CashPayment::whereIn('document_request_id', (clone $query)->select('id'));
        $summary = [
            'requests' => (clone $query)->count(),
            'fees' => number_format((float) (clone $query)->sum('fee'), 2, '.', ''),
            'collected' => number_format((float) $payments->sum('amount_paid'), 2, '.', ''),
            'paid' => (clone $query)->where('payment_status', 'Paid')->count(),
            'released' => (clone $query)->whereNotNull('released_at')->count(),
            'by_status' => (clone $query)->select('status')->selectRaw('COUNT(*) AS total')->groupBy('status')->pluck('total', 'status'),
        ];
        $records = $this->rows($query)->orderByDesc('submitted_at')->orderByDesc('id')->paginate(25);

        return response()->json(['summary' => $summary, 'records' => $records]);
    }

    private function rows(Builder $query): Builder
    {
        return $query->select(['id', 'tracking_number', 'document_snapshot', 'resident_snapshot', 'status', 'fee', 'payment_status', 'submitted_at', 'released_at', 'archived_at'])
            ->withSum('payments as amount_collected', 'amount_paid');
    }

    public function export(Request $request)
    {
        $query = $this->rows($this->records($request));

        return response()->streamDownload(function () use ($query): void {
            $output = fopen('php://output', 'w');
            fwrite($output, "\xEF\xBB\xBF");
            fputcsv($output, ['Tracking number', 'Resident', 'Document', 'Submitted', 'Status', 'Fee (PHP)', 'Payment status', 'Collected (PHP)', 'Released', 'Archived']);
            foreach ($query->lazyById(200) as $record) {
                $cells = [$record->tracking_number, $record->resident_snapshot['name'] ?? '', $record->document_snapshot['name'] ?? '',
                    $record->submitted_at?->toDateTimeString(), $record->status, $record->fee, $record->payment_status,
                    number_format((float) $record->amount_collected, 2, '.', ''), $record->released_at?->toDateTimeString(), $record->archived_at ? 'Yes' : 'No'];
                // Spreadsheet applications must treat resident-supplied text as text.
                $cells = array_map(fn ($value) => preg_match('/^[\s\x00-\x1f]*[=+@-]/u', (string) $value) ? "'".$value : (string) $value, $cells);
                fputcsv($output, $cells);
            }
            fclose($output);
        }, 'ebaryo-transactions-'.now()->format('Y-m-d').'.csv', ['Content-Type' => 'text/csv; charset=UTF-8', 'Cache-Control' => 'private, no-store']);
    }
}
