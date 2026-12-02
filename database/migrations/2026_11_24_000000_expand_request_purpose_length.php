<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // PostgreSQL enforces varchar lengths; the request form permits 500 characters.
        Schema::table('document_requests', fn (Blueprint $table) => $table->text('purpose')->change());
    }

    public function down(): void
    {
        // Keep existing long purposes intact rather than truncating user records.
    }
};
