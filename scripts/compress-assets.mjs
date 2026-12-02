import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';
import { gzipSync } from 'node:zlib';

const directory = resolve('public/build/assets');
let original = 0;
let compressed = 0;
for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !['.js', '.css'].includes(extname(entry.name))) continue;
    const path = join(directory, entry.name);
    const bytes = readFileSync(path);
    const gzip = gzipSync(bytes, { level: 9 });
    writeFileSync(path + '.gz', gzip);
    original += bytes.length;
    compressed += gzip.length;
}
console.log(`Compressed JS/CSS ready: ${(original / 1024).toFixed(0)} KB → ${(compressed / 1024).toFixed(0)} KB.`);
