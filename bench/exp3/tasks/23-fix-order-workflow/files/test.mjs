import assert from 'node:assert/strict';
import { Order, TransitionError } from './order.mjs';

let t = 1000;
const order = new Order({ id: 'o1', total: 50, now: () => t });
assert.equal(order.state, 'pending');

assert.throws(() => order.ship('T-1'), (err) => err instanceof TransitionError && err.from === 'pending' && err.event === 'ship');
assert.equal(order.state, 'pending');

order.pay(50);
assert.equal(order.state, 'paid');
assert.throws(() => order.deliver(), TransitionError);
t = 1500;
order.ship('T-1');
assert.equal(order.state, 'shipped');
t = 1750;
order.deliver();
assert.equal(order.state, 'delivered');

assert.deepEqual(order.history, [
  { from: 'pending', to: 'paid', event: 'pay', at: 1000 },
  { from: 'paid', to: 'shipped', event: 'ship', at: 1500 },
  { from: 'shipped', to: 'delivered', event: 'deliver', at: 1750 },
]);
order.history.pop();
assert.equal(order.history.length, 3);

const other = new Order({ id: 'o2', total: 20, now: () => t });
other.pay(20);
other.cancel();
assert.equal(other.state, 'cancelled');

console.log('ok');
