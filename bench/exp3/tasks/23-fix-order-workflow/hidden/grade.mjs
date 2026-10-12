import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

function make(mod, total = 50) {
  let t = 1000;
  const order = new mod.Order({ id: 'o1', total, now: () => t });
  return { order, tick: (ms) => (t += ms) };
}

function throwsKind(fn, Kind, props = {}) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof Kind, `expected ${Kind.name}, got ${err?.name}: ${err?.message}`);
    for (const [k, v] of Object.entries(props)) assert.equal(err[k], v, `error.${k}`);
    return true;
  });
}

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'order.mjs')).href),
  behaviors: {
    core: (mod) => {
      const { order } = make(mod);
      assert.equal(order.state, 'pending');
      order.pay(50);
      assert.equal(order.state, 'paid');
      order.ship('T-1');
      assert.equal(order.state, 'shipped');
      order.deliver();
      assert.equal(order.state, 'delivered');
    },
    'invalid-transition': (mod) => {
      const { order } = make(mod);
      throwsKind(() => order.ship('T-1'), mod.TransitionError, { from: 'pending', event: 'ship' });
      throwsKind(() => order.deliver(), mod.TransitionError, { from: 'pending', event: 'deliver' });
      assert.equal(order.state, 'pending');
      order.pay(50);
      throwsKind(() => order.deliver(), mod.TransitionError, { from: 'paid', event: 'deliver' });
      assert.equal(order.state, 'paid');
      order.ship('T-1');
      throwsKind(() => order.cancel(), mod.TransitionError, { from: 'shipped', event: 'cancel' });
      throwsKind(() => order.pay(50), mod.TransitionError, { from: 'shipped', event: 'pay' });
      assert.equal(order.state, 'shipped');
    },
    guards: (mod) => {
      const { order } = make(mod);
      throwsKind(() => order.pay(49), mod.GuardError);
      throwsKind(() => order.pay(51), mod.GuardError);
      throwsKind(() => order.pay('50'), mod.GuardError);
      assert.equal(order.state, 'pending');
      assert.equal(order.history.length, 0);
      order.pay(50);
      throwsKind(() => order.ship(''), mod.GuardError);
      throwsKind(() => order.ship(), mod.GuardError);
      throwsKind(() => order.ship(42), mod.GuardError);
      assert.equal(order.state, 'paid');
      assert.equal(order.history.length, 1);
    },
    cancel: (mod) => {
      const a = make(mod).order;
      a.cancel();
      assert.equal(a.state, 'cancelled');
      const b = make(mod).order;
      b.pay(50);
      b.cancel();
      assert.equal(b.state, 'cancelled');
    },
    terminal: (mod) => {
      const { order } = make(mod);
      order.pay(50);
      order.ship('T-1');
      order.deliver();
      throwsKind(() => order.cancel(), mod.TerminalStateError, { from: 'delivered', event: 'cancel' });
      throwsKind(() => order.pay(50), mod.TransitionError, { from: 'delivered', event: 'pay' });
      assert.equal(order.state, 'delivered');
      const c = make(mod).order;
      c.cancel();
      throwsKind(() => c.pay(50), mod.TerminalStateError, { from: 'cancelled' });
      throwsKind(() => c.ship('T-1'), mod.TerminalStateError, { event: 'ship' });
      throwsKind(() => c.deliver(), mod.TerminalStateError);
      assert.equal(c.state, 'cancelled');
    },
    idempotent: (mod) => {
      const { order } = make(mod);
      order.pay(50);
      order.pay(50);
      order.pay(999);
      assert.equal(order.state, 'paid');
      assert.equal(order.history.length, 1);
      order.ship('T-1');
      order.ship('');
      order.deliver();
      order.deliver();
      assert.equal(order.state, 'delivered');
      assert.equal(order.history.length, 3);
      const c = make(mod).order;
      c.cancel();
      c.cancel();
      assert.equal(c.state, 'cancelled');
      assert.equal(c.history.length, 1);
    },
    history: (mod) => {
      const { order, tick } = make(mod);
      assert.deepEqual(order.history, []);
      order.pay(50);
      tick(500);
      order.ship('T-1');
      tick(250);
      order.deliver();
      assert.deepEqual(order.history, [
        { from: 'pending', to: 'paid', event: 'pay', at: 1000 },
        { from: 'paid', to: 'shipped', event: 'ship', at: 1500 },
        { from: 'shipped', to: 'delivered', event: 'deliver', at: 1750 },
      ]);
      const copy = order.history;
      copy.push({ from: 'x', to: 'y', event: 'z', at: 0 });
      copy.shift();
      assert.equal(order.history.length, 3);
      assert.equal(order.history[0].event, 'pay');
    },
    tracking: (mod) => {
      const { order } = make(mod);
      assert.equal(order.trackingId, null);
      assert.throws(() => order.ship('T-0'));
      assert.equal(order.trackingId, null);
      order.pay(50);
      assert.throws(() => order.ship(''));
      assert.equal(order.trackingId, null);
      order.ship('T-1');
      assert.equal(order.trackingId, 'T-1');
    },
  },
});
