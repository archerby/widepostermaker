import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompressRunner } from '../../src/js/pdftools/ui/compress-runner.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Stand-in for the compression worker: `ready` posts the start-up message, `respond` answers jobs. */
class FakeWorker extends EventTarget {
  static instances = [];
  static behaviour = {};
  constructor() {
    super();
    this.listeners = new Set();
    this.terminated = false;
    FakeWorker.instances.push(this);
    if (FakeWorker.behaviour.ready) queueMicrotask(() => this.sendReady());
  }
  sendReady() {
    this.dispatchEvent(new MessageEvent('message', { data: { type: 'ready', supported: true } }));
  }
  addEventListener(type, fn, opts) {
    this.listeners.add(fn);
    super.addEventListener(type, fn, opts);
  }
  removeEventListener(type, fn, opts) {
    this.listeners.delete(fn);
    super.removeEventListener(type, fn, opts);
  }
  postMessage(msg) {
    if (FakeWorker.behaviour.cloneFails) throw new DOMException('could not be cloned', 'DataCloneError');
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { id: msg.id, type: 'done', bytes: msg.bytes, images: 0, replaced: 0 } })));
  }
  terminate() {
    this.terminated = true;
  }
}

function withFakeWorker(behaviour) {
  FakeWorker.instances = [];
  FakeWorker.behaviour = behaviour;
  globalThis.Worker = FakeWorker;
}

test.afterEach(() => {
  delete globalThis.Worker;
});

test('Cancel while the worker is still starting rejects at once and leaves that worker to start', async () => {
  withFakeWorker({ ready: false });
  const runner = createCompressRunner();
  const ctl = new AbortController();
  const job = runner.compress(new Uint8Array([1, 2, 3]), 2, { signal: ctl.signal });
  await sleep(20);
  ctl.abort();
  const outcome = await Promise.race([job.then(() => 'resolved', (err) => err?.code || String(err)), sleep(1000).then(() => 'still waiting')]);
  assert.equal(outcome, 'aborted');
  const [worker] = FakeWorker.instances;
  assert.equal(FakeWorker.instances.length, 1);
  assert.equal(worker.terminated, false);
  // once it has started, the next job runs in it
  worker.sendReady();
  const out = await runner.compress(new Uint8Array([4, 5]), 2, {});
  assert.deepEqual([...out.bytes], [4, 5]);
  assert.equal(FakeWorker.instances.length, 1);
});

test('an already cancelled job does not wait for the worker either', async () => {
  withFakeWorker({ ready: false });
  const runner = createCompressRunner();
  const ctl = new AbortController();
  ctl.abort();
  const outcome = await Promise.race([runner.compress(new Uint8Array(1), 2, { signal: ctl.signal }).then(() => 'resolved', (err) => err?.code), sleep(1000).then(() => 'still waiting')]);
  assert.equal(outcome, 'aborted');
});

test('a job the worker cannot be sent (DataCloneError) fails without leaving listeners behind', async () => {
  withFakeWorker({ ready: true, cloneFails: true });
  const runner = createCompressRunner();
  assert.equal(await runner.engine(), 'worker');
  const [worker] = FakeWorker.instances;
  assert.equal(worker.listeners.size, 0, 'start-up listeners removed');
  const ctl = new AbortController();
  await assert.rejects(runner.compress(new Uint8Array(8), 2, { signal: ctl.signal }), (err) => err.name === 'DataCloneError');
  assert.equal(worker.listeners.size, 0, 'job listeners removed');
  ctl.abort(); // a stale abort listener would terminate and restart the worker
  assert.equal(worker.terminated, false);
  assert.equal(FakeWorker.instances.length, 1);
});
