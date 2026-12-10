import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('public', { recursive: true });
await copyFile('strategy-core.js', 'public/strategy-core.js');
