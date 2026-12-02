<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        $mapping = [
            'Submitted' => 'Pending', 'Under Review' => 'Pending', 'For Correction' => 'Pending',
            'Approved' => 'Accept', 'Processing' => 'Accept',
            'Rejected' => 'Reject', 'Cancelled' => 'Reject', 'Expired' => 'Reject',
            'Ready for Pickup' => 'Ready to Pickup',
        ];
        foreach ($mapping as $old => $new) {
            DB::table('document_requests')->where('status', $old)->update(['status' => $new]);
            DB::table('request_timelines')->where('status', $old)->update(['status' => $new]);
        }
        DB::table('document_requests')->where('status', 'Released')->where('payment_status', 'Paid')->update(['status' => 'Paid']);
        DB::table('document_requests')->where('status', 'Released')->update(['status' => 'Ready to Pickup']);
        DB::table('request_timelines')->where('status', 'Released')->update(['status' => 'Ready to Pickup']);
        // Keep historical rejection/cancellation details on their original records.
        DB::table('document_requests')->where('status', 'Ready to Pickup')->update(['pickup_deadline' => null]);
    }

    public function down(): void
    {
        foreach (['Pending' => 'Submitted', 'Accept' => 'Approved', 'Reject' => 'Rejected', 'Ready to Pickup' => 'Ready for Pickup', 'Paid' => 'Released'] as $old => $new) {
            DB::table('document_requests')->where('status', $old)->update(['status' => $new]);
            DB::table('request_timelines')->where('status', $old)->update(['status' => $new]);
        }
    }
};
