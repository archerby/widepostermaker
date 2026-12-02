import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { compressPdf, worthKeeping } from '../../src/js/pdftools/ops/compress.js';
import { pruneUnreachable, inflate } from '../../src/js/pdftools/ops/compress-images.js';
import { rasterScale, RASTER } from '../../src/js/pdftools/ops/compress-raster.js';
import { makeImagePdf, imageInfo, fakeCodec, gradient, pngFilterRows } from './image-fixtures.mjs';

const BIG_JPEG = new Uint8Array(200_000).fill(9);

test('level 2 replaces a 300-dpi JPEG by a 110-dpi JPEG and keeps everything else of the dict', async () => {
  // 3000 × 2250 px on a 720 × 540 pt page = 300 dpi
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'ICC3', extra: { Interpolate: true } }]);
  const codec = fakeCodec();
  const result = await compressPdf(bytes, { level: 2, codec });
  assert.equal(codec.calls.length, 1);
  const call = codec.calls[0];
  assert.deepEqual([call.kind, call.width, call.height, call.targetWidth, call.targetHeight, call.quality], ['jpeg', 3000, 2250, 1100, 825, 0.7]);
  assert.equal(call.bytes.length, BIG_JPEG.length);
  assert.deepEqual([result.images, result.replaced], [1, 1]);
  const info = await imageInfo(result.bytes, nums[0]);
  assert.deepEqual([info.filter, info.colorSpace, info.width, info.height, info.bpc, info.contents.length], ['/DCTDecode', '/DeviceRGB', 1100, 825, 8, 100]);
  const { PDFDocument, PDFName, PDFRef } = await getPdfLib();
  const out = await PDFDocument.load(result.bytes);
  assert.equal(String(out.context.lookup(PDFRef.of(nums[0], 0)).dict.get(PDFName.of('Interpolate'))), 'true');
  assert.ok(result.bytes.length < bytes.length / 10);
});

test('an image is kept when the new JPEG is not at most 90 % of the old bytes', async () => {
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  const result = await compressPdf(bytes, { level: 1, codec: fakeCodec({ size: () => Math.floor(BIG_JPEG.length * 0.9) + 1 }) });
  assert.equal(result.replaced, 0);
  assert.deepEqual((await imageInfo(result.bytes, nums[0])).contents, BIG_JPEG);
});

test('Flate images are inflated and un-predicted before the codec sees them; gray is passed as 1 component', async () => {
  const w = 600;
  const h = 450;
  const raw = gradient(w, h, 1, 5);
  const data = new Uint8Array(deflateSync(pngFilterRows(raw, w, 1, [0, 1, 2, 3, 4])));
  const { bytes } = await makeImagePdf([{ w, h, data, filter: 'FlateDecode', cs: 'DeviceGray', parms: { Predictor: 15, Colors: 1, Columns: w, BitsPerComponent: 8 } }]);
  const codec = fakeCodec();
  await compressPdf(bytes, { level: 1, codec });
  const call = codec.calls[0];
  assert.equal(call.kind, 'raw');
  assert.equal(call.comps, 1);
  assert.deepEqual(call.pixels, raw);
  // 600 px over 720 pt = 60 dpi: below every level, so the size is unchanged
  assert.deepEqual([call.targetWidth, call.targetHeight], [600, 450]);
});

test('an image without any filter goes to the codec as it is stored, and is replaced', async () => {
  const raw = gradient(700, 500, 3, 9);
  const { bytes, nums } = await makeImagePdf([{ w: 700, h: 500, data: raw, cs: 'DeviceRGB' }]);
  const codec = fakeCodec();
  const result = await compressPdf(bytes, { level: 2, codec });
  assert.equal(codec.calls.length, 1);
  assert.deepEqual([codec.calls[0].kind, codec.calls[0].comps], ['raw', 3]);
  assert.deepEqual(codec.calls[0].pixels, raw);
  assert.deepEqual([result.images, result.replaced], [1, 1]);
  const info = await imageInfo(result.bytes, nums[0]);
  assert.deepEqual([info.filter, info.contents.length], ['/DCTDecode', 100]);
  // Too few samples for its size: kept as it was.
  const short = await makeImagePdf([{ w: 700, h: 500, data: raw.subarray(0, raw.length - 1), cs: 'DeviceRGB' }]);
  const kept = await compressPdf(short.bytes, { level: 2, codec: fakeCodec() });
  assert.equal(kept.replaced, 0);
});

test('inflate: a zlib stream without its Adler-32 checksum still gives the expected bytes; a cut one does not', async () => {
  const raw = gradient(300, 200, 3, 4);
  const z = new Uint8Array(deflateSync(raw));
  assert.deepEqual(await inflate(z, raw.length), raw);
  assert.deepEqual(await inflate(z), raw); // length unknown: everything there is
  assert.deepEqual(await inflate(z.subarray(0, z.length - 4), raw.length), raw);
  await assert.rejects(inflate(z.subarray(0, z.length - 4))); // no expected length: an error is an error
  await assert.rejects(inflate(z.subarray(0, Math.floor(z.length * 0.8)), raw.length));
  // More data than the image needs is not kept.
  assert.deepEqual(await inflate(z, 1000), raw.subarray(0, 1000));
});

test('a Flate image without the zlib checksum is recompressed; a truncated one is kept', async () => {
  const raw = gradient(700, 500, 3, 2);
  const z = new Uint8Array(deflateSync(raw));
  const { bytes, nums } = await makeImagePdf([
    { w: 700, h: 500, data: z.subarray(0, z.length - 4), filter: 'FlateDecode', cs: 'DeviceRGB' },
    { w: 700, h: 500, data: z.subarray(0, z.length - 200), filter: 'FlateDecode', cs: 'DeviceRGB' },
  ]);
  const codec = fakeCodec();
  const result = await compressPdf(bytes, { level: 2, codec });
  assert.equal(codec.calls.length, 1);
  assert.deepEqual(codec.calls[0].pixels, raw);
  assert.deepEqual([result.images, result.replaced], [2, 1]);
  assert.deepEqual((await imageInfo(result.bytes, nums[1])).contents, z.subarray(0, z.length - 200));
});

test('a Flate image that does not inflate is skipped without failing the document', async () => {
  const { bytes, nums } = await makeImagePdf([
    { w: 300, h: 200, data: new Uint8Array([1, 2, 3, 4, 5]), filter: 'FlateDecode', cs: 'DeviceRGB' },
    { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' },
  ]);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec() });
  assert.deepEqual([result.images, result.replaced], [2, 1]);
  assert.deepEqual((await imageInfo(result.bytes, nums[0])).contents, new Uint8Array([1, 2, 3, 4, 5]));
});

test('a codec failure skips that image only', async () => {
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec({ fail: true }) });
  assert.equal(result.replaced, 0);
  assert.deepEqual((await imageInfo(result.bytes, nums[0])).contents, BIG_JPEG);
});

test('/SMask stays attached to the replaced image and the mask itself is untouched; CMYK is untouched', async () => {
  const mask = new Uint8Array(deflateSync(gradient(3000, 2250, 1)));
  const { bytes, nums, smaskNums } = await makeImagePdf([
    { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB', smask: { w: 3000, h: 2250, data: mask, filter: 'FlateDecode' } },
    { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceCMYK' },
  ]);
  const codec = fakeCodec();
  const result = await compressPdf(bytes, { level: 3, codec });
  assert.equal(codec.calls.length, 1);
  const base = await imageInfo(result.bytes, nums[0]);
  assert.equal(base.smask, smaskNums[0]);
  const sm = await imageInfo(result.bytes, smaskNums[0]);
  assert.deepEqual([sm.filter, sm.colorSpace, sm.width], ['/FlateDecode', '/DeviceGray', 3000]);
  assert.deepEqual(sm.contents, mask);
  assert.deepEqual((await imageInfo(result.bytes, nums[1])).contents, BIG_JPEG);
});

test('page thumbnails are removed from the pages and from the file', async () => {
  const { bytes, thumbNums } = await makeImagePdf([{ w: 10, h: 10, data: BIG_JPEG.subarray(0, 50), filter: 'DCTDecode', cs: 'DeviceRGB', thumb: true }]);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec() });
  const { PDFDocument, PDFName, PDFRef } = await getPdfLib();
  const out = await PDFDocument.load(result.bytes);
  assert.equal(out.getPage(0).node.get(PDFName.of('Thumb')), undefined);
  assert.equal(out.context.lookup(PDFRef.of(thumbNums[0], 0)), undefined);
});

test('pruneUnreachable deletes objects no trailer entry reaches and keeps the rest', async () => {
  const lib = await getPdfLib();
  const doc = await lib.PDFDocument.create();
  doc.setTitle('kept');
  doc.addPage([100, 100]);
  const orphan = doc.context.register(doc.context.obj({ Secret: 'old revision' }));
  const before = doc.context.enumerateIndirectObjects().length;
  assert.equal(pruneUnreachable(lib, doc), 1);
  assert.equal(doc.context.lookup(orphan), undefined);
  assert.equal(doc.context.enumerateIndirectObjects().length, before - 1);
  const reloaded = await lib.PDFDocument.load(await doc.save());
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(reloaded.getTitle(), 'kept');
});

test('progress is reported per eligible image and abort stops the run', async () => {
  const spec = { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' };
  const { bytes } = await makeImagePdf([spec, spec, spec]);
  const seen = [];
  await compressPdf(bytes, { level: 2, codec: fakeCodec(), onProgress: (d, t) => seen.push(`${d}/${t}`) });
  assert.deepEqual(seen, ['1/3', '2/3', '3/3']);
  const ac = new AbortController();
  const codec = fakeCodec({ size: () => { ac.abort(); return 100; } });
  await assert.rejects(compressPdf(bytes, { level: 2, codec, signal: ac.signal }), (err) => err.code === 'aborted');
  assert.equal(codec.calls.length, 1);
});

test('compressPdf refuses unknown levels and passes on pdf-io errors', async () => {
  const { bytes } = await makeImagePdf([{ w: 10, h: 10, data: BIG_JPEG.subarray(0, 50), filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  await assert.rejects(compressPdf(bytes, { level: 4, codec: fakeCodec() }), (err) => err.code === 'unsupported');
  await assert.rejects(compressPdf(bytes.subarray(0, bytes.length - 40), { level: 2, codec: fakeCodec() }), (err) => err.code === 'corrupt');
});

test('images that are deleted anyway (removed page, thumbnail) never reach the codec nor the counts', async () => {
  const { PDFDocument, PDFName } = await getPdfLib();
  const spec = { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' };
  const { bytes, nums } = await makeImagePdf([spec, spec]);
  const doc = await PDFDocument.load(bytes);
  doc.removePage(1); // its image stays in the file as an orphan, like an old revision's
  const thumb = doc.context.register(doc.context.stream(BIG_JPEG, { Type: 'XObject', Subtype: 'Image', Width: 3000, Height: 2250, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' }));
  doc.getPage(0).node.set(PDFName.of('Thumb'), thumb);
  const codec = fakeCodec();
  const seen = [];
  const result = await compressPdf(await doc.save(), { level: 2, codec, onProgress: (d, t) => seen.push(`${d}/${t}`) });
  assert.equal(codec.calls.length, 1);
  assert.deepEqual([result.images, result.replaced], [1, 1]);
  assert.deepEqual(seen, ['1/1']);
  assert.equal((await imageInfo(result.bytes, nums[0])).contents.length, 100);
  assert.equal(await imageInfo(result.bytes, nums[1]), null);
  assert.equal(await imageInfo(result.bytes, thumb.objectNumber), null);
});

test('objects only a replaced image used (its ICC profile) are not left behind', async () => {
  const { PDFDocument, PDFName, PDFRef } = await getPdfLib();
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'ICC3' }]);
  const src = await PDFDocument.load(bytes);
  const cs = src.context.lookup(src.context.lookup(PDFRef.of(nums[0], 0)).dict.get(PDFName.of('ColorSpace')));
  const profile = cs.get(1);
  assert.ok(profile instanceof PDFRef);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec() });
  assert.equal(result.replaced, 1);
  assert.equal(await imageInfo(result.bytes, profile.objectNumber), null);
});

test('a page without any MediaBox does not fail the run', async () => {
  const { PDFDocument, PDFName } = await getPdfLib();
  const { bytes } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  const doc = await PDFDocument.load(bytes);
  doc.getPage(0).node.delete(PDFName.of('MediaBox'));
  const codec = fakeCodec();
  const result = await compressPdf(await doc.save(), { level: 2, codec });
  assert.deepEqual([result.images, result.replaced], [1, 1]);
  // 3000 px over 842 pt (A4 long side) = 257 dpi → 110 dpi
  assert.deepEqual([codec.calls[0].targetWidth, codec.calls[0].targetHeight], [1286, 965]);
});

test('worthKeeping: only results at least 1 % smaller', () => {
  assert.equal(worthKeeping(1000, 989), true);
  assert.equal(worthKeeping(1000, 990), false);
  assert.equal(worthKeeping(1000, 1200), false);
});

test('rasterScale: 100 dpi, longest side capped at 4096 px', () => {
  assert.deepEqual(RASTER, { dpi: 100, quality: 0.6, maxSide: 4096 });
  assert.equal(rasterScale(595, 842), 100 / 72);
  const a0 = rasterScale(2384, 3370); // A0 at 100 dpi would be 4681 px tall
  assert.ok(Math.abs(3370 * a0 - 4096) < 1e-9);
});
