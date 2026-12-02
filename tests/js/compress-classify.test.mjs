import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { classifyImage, findImages, targetSize, longestPageSide, LEVELS, MAX_PIXELS } from '../../src/js/pdftools/ops/compress-images.js';
import { makeImagePdf, gradient } from './image-fixtures.mjs';

const jpegish = new Uint8Array(4000).fill(7); // contents are not parsed by classification
const flate = (w, h, comps) => new Uint8Array(deflateSync(gradient(w, h, comps)));

async function classify(spec) {
  const lib = await getPdfLib();
  const { bytes, nums } = await makeImagePdf([spec]);
  const doc = await lib.PDFDocument.load(bytes);
  return classifyImage(lib, doc.context, doc.context.lookup(lib.PDFRef.of(nums[0], 0)).dict);
}

test('levels follow the spec table', () => {
  assert.deepEqual(LEVELS, { 1: { dpi: 150, quality: 0.8 }, 2: { dpi: 110, quality: 0.7 }, 3: { dpi: 72, quality: 0.6 } });
});

test('eligible: DCT RGB/Gray/ICC1/ICC3 and 8-bit Flate RGB/Gray with or without PNG predictor', async () => {
  for (const cs of ['DeviceRGB', 'DeviceGray', 'ICC1', 'ICC3']) {
    const r = await classify({ w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs });
    assert.equal(r.kind, 'jpeg', cs);
    assert.equal(r.comps, cs.endsWith('1') || cs === 'DeviceGray' ? 1 : 3, cs);
  }
  assert.deepEqual(await classify({ w: 40, h: 30, data: flate(40, 30, 3), filter: 'FlateDecode', cs: 'DeviceRGB' }), { kind: 'raw', width: 40, height: 30, comps: 3, predictor: false, inflate: true });
  assert.deepEqual(
    await classify({ w: 40, h: 30, data: flate(40, 30, 1), filter: ['FlateDecode'], cs: 'DeviceGray', parms: { Predictor: 15, Colors: 1, Columns: 40, BitsPerComponent: 8 } }),
    { kind: 'raw', width: 40, height: 30, comps: 1, predictor: true, inflate: true },
  );
});

test('eligible: 8-bit RGB/Gray images stored without any filter (raw samples, nothing to inflate)', async () => {
  assert.deepEqual(await classify({ w: 40, h: 30, data: gradient(40, 30, 3), cs: 'DeviceRGB' }), { kind: 'raw', width: 40, height: 30, comps: 3, predictor: false, inflate: false });
  assert.deepEqual(await classify({ w: 40, h: 30, data: gradient(40, 30, 1), filter: [], cs: 'ICC1' }), { kind: 'raw', width: 40, height: 30, comps: 1, predictor: false, inflate: false });
  // An empty /DecodeParms (MuPDF writes one when it decompresses) changes nothing.
  assert.deepEqual(await classify({ w: 40, h: 30, data: gradient(40, 30, 3), cs: 'ICC3', parms: {} }), { kind: 'raw', width: 40, height: 30, comps: 3, predictor: false, inflate: false });
});

test('skipped: CMYK, Indexed, CalRGB, ICC4, 16-bit, 1-bit, JBIG2, JPX, CCITT, chains, Decode, ImageMask, colour-key Mask', async () => {
  const cases = [
    [{ cs: 'DeviceCMYK', filter: 'DCTDecode' }, 'colorSpace'],
    [{ cs: 'Indexed', filter: 'FlateDecode' }, 'colorSpace'],
    [{ cs: 'CalRGB', filter: 'FlateDecode' }, 'colorSpace'],
    [{ cs: 'ICC4', filter: 'DCTDecode' }, 'colorSpace'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', bpc: 16 }, 'bits'],
    [{ cs: 'DeviceGray', filter: 'FlateDecode', bpc: 1 }, 'bits'],
    [{ cs: 'DeviceGray', filter: 'JBIG2Decode', bpc: 1 }, 'bits'],
    [{ cs: 'DeviceRGB', filter: 'JPXDecode' }, 'filter'],
    [{ cs: 'DeviceGray', filter: 'CCITTFaxDecode' }, 'filter'],
    [{ cs: 'DeviceRGB', filter: ['FlateDecode', 'DCTDecode'] }, 'filter'],
    [{ cs: 'DeviceRGB', filter: 'DCTDecode', extra: { Decode: [1, 0, 1, 0, 1, 0] } }, 'decode'],
    [{ filter: 'FlateDecode', bpc: 1, extra: { ImageMask: true } }, 'imageMask'],
    [{ cs: 'DeviceRGB', filter: 'DCTDecode', extra: { Mask: [0, 10, 0, 10, 0, 10] } }, 'colorKeyMask'],
    [{ cs: 'DeviceRGB', filter: 'DCTDecode', parms: { ColorTransform: 0 } }, 'colorTransform'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', parms: { Predictor: 2, Colors: 3, Columns: 40 } }, 'predictor'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', parms: { Predictor: 12, Colors: 1, Columns: 40 } }, 'predictor'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', parms: { Predictor: 12, Colors: 3, Columns: 39 } }, 'predictor'],
    [{ cs: 'DeviceRGB', parms: { Predictor: 12, Colors: 3, Columns: 40 } }, 'decodeParms'],
    [{ cs: 'DeviceCMYK' }, 'colorSpace'],
    [{ cs: 'DeviceRGB', bpc: 16 }, 'bits'],
  ];
  for (const [spec, reason] of cases) {
    const r = await classify({ w: 40, h: 30, data: jpegish, ...spec });
    assert.equal(r.skip, reason, JSON.stringify(spec));
  }
});

test('skipped: an image whose SMask has /Matte, and images over MAX_PIXELS', async () => {
  const matte = await classify({ w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs: 'DeviceRGB', smask: { w: 40, h: 30, data: flate(40, 30, 1), filter: 'FlateDecode', extra: { Matte: [0, 0, 0] } } });
  assert.equal(matte.skip, 'matte');
  const side = Math.ceil(Math.sqrt(MAX_PIXELS)) + 1;
  const big = await classify({ w: side, h: side, data: jpegish, filter: 'DCTDecode', cs: 'DeviceRGB' });
  assert.equal(big.skip, 'tooLarge');
});

test('findImages: soft masks are never candidates, their base images are', async () => {
  const lib = await getPdfLib();
  const { bytes, nums, smaskNums } = await makeImagePdf([
    { w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs: 'DeviceRGB', smask: { w: 40, h: 30, data: flate(40, 30, 1), filter: 'FlateDecode' } },
    { w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs: 'DeviceCMYK' },
  ]);
  const doc = await lib.PDFDocument.load(bytes);
  const { eligible, skipped } = findImages(lib, doc);
  assert.deepEqual(eligible.map((e) => e.ref.objectNumber), [nums[0]]);
  assert.deepEqual(skipped.map((s) => [s.ref.objectNumber, s.info.skip]).sort(), [[nums[1], 'colorSpace'], [smaskNums[0], 'mask']].sort());
});

test('targetSize: longest image side over the longest page side, never upscales', () => {
  // 3000 px across a 720 pt (10 in) page = 300 dpi
  assert.deepEqual(targetSize(3000, 2000, 720, 150), { width: 1500, height: 1000 });
  assert.deepEqual(targetSize(3000, 2000, 720, 110), { width: 1100, height: 733 });
  assert.deepEqual(targetSize(2000, 3000, 720, 72), { width: 480, height: 720 });
  assert.deepEqual(targetSize(600, 400, 720, 72), { width: 600, height: 400 }); // 60 dpi: unchanged
  assert.deepEqual(targetSize(4, 1, 720, 72), { width: 4, height: 1 });
  assert.deepEqual(targetSize(100000, 1, 720, 72), { width: 720, height: 1 }); // never 0
});

test('longestPageSide: the largest MediaBox side of any page', async () => {
  const lib = await getPdfLib();
  const doc = await lib.PDFDocument.create();
  doc.addPage([595, 842]);
  doc.addPage([1191, 400]);
  assert.equal(longestPageSide(lib, doc), 1191);
});

test('longestPageSide: a page without a MediaBox is ignored; with none at all it is A4 (842 pt)', async () => {
  const lib = await getPdfLib();
  const doc = await lib.PDFDocument.create();
  doc.addPage([595, 600]);
  const boxless = doc.addPage([2000, 2000]);
  boxless.node.delete(lib.PDFName.of('MediaBox'));
  assert.equal(longestPageSide(lib, doc), 600);
  doc.getPage(0).node.set(lib.PDFName.of('MediaBox'), doc.context.obj([0, 0, 'x', 10])); // not numbers: unusable
  assert.equal(longestPageSide(lib, doc), 842);
  doc.catalog.Pages().set(lib.PDFName.of('MediaBox'), doc.context.obj([0, 0, 300, 1000])); // inherited
  assert.equal(longestPageSide(lib, doc), 1000);
});

test('longestPageSide: sides are multiplied by the page /UserUnit', async () => {
  const lib = await getPdfLib();
  const doc = await lib.PDFDocument.create();
  doc.addPage([842, 595]);
  doc.addPage([1440, 720]).node.set(lib.PDFName.of('UserUnit'), lib.PDFNumber.of(10)); // 200 in × 100 in
  assert.equal(longestPageSide(lib, doc), 14400);
  doc.getPage(1).node.set(lib.PDFName.of('UserUnit'), lib.PDFNumber.of(-3)); // invalid: 1
  assert.equal(longestPageSide(lib, doc), 1440);
});
