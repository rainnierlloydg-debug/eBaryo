<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class DocumentTemplate extends Model
{
    protected $fillable = ['document_id', 'name', 'body', 'uploaded_path'];

    public function needsWordLayoutRendering(): bool
    {
        return $this->uploaded_path && ! str_contains($this->body, 'id="word-template-layout"')
            && ! self::where('uploaded_path', $this->uploaded_path)->where('id', '<', $this->id)->exists();
    }

    public function document(): BelongsTo
    {
        return $this->belongsTo(Document::class);
    }
}
