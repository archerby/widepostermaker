import { writeFileSync } from 'node:fs';
import { makeZip } from '../../src/js/pdftools/core/zip.js';

const big = new Uint8Array(1024);
for (let i = 0; i < big.length; i += 1) big[i] = i % 256;
const zip = makeZip([
  { name: 'a.pdf', bytes: new TextEncoder().encode('%PDF-1.7 hello') },
  { name: 'пример_p1-3.pdf', bytes: big },
  { name: 'empty.txt', bytes: new Uint8Array(0) },
]);
writeFileSync(process.argv[2], zip);
