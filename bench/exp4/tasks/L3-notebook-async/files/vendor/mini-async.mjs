// mini-async 0.4.1 (vendored). Small control-flow helpers for Node-style callbacks.
// Copyright (c) the mini-async authors. MIT licence. Do not edit: synced from upstream.

function once(fn) {
  let called = false;
  return function (...args) {
    if (called) return;
    called = true;
    fn.apply(this, args);
  };
}

/**
 * Calls iterator(item, next) for each item, one at a time. Stops at the first error.
 */
export function eachSeries(items, iterator, callback) {
  callback = once(callback);
  const list = Array.from(items);
  let i = 0;
  function step() {
    if (i >= list.length) return callback(null);
    const item = list[i++];
    let sync = true;
    iterator(item, once((err) => {
      if (err) return callback(err);
      if (sync) setImmediate(step);
      else step();
    }));
    sync = false;
  }
  step();
}

/**
 * Like eachSeries, but collects the values passed to next(err, value).
 */
export function mapSeries(items, iterator, callback) {
  const results = [];
  eachSeries(
    items,
    (item, next) => iterator(item, (err, value) => {
      if (err) return next(err);
      results.push(value);
      next(null);
    }),
    (err) => (err ? callback(err) : callback(null, results)),
  );
}

/**
 * Runs tasks in order, passing each one's results to the next.
 */
export function waterfall(tasks, callback) {
  callback = once(callback);
  let i = 0;
  function next(err, ...args) {
    if (err) return callback(err);
    if (i >= tasks.length) return callback(null, ...args);
    const task = tasks[i++];
    task(...args, once(next));
  }
  next(null);
}

/**
 * Runs tasks in order and collects their results.
 */
export function series(tasks, callback) {
  mapSeries(tasks, (task, next) => task(next), callback);
}

/**
 * Runs at most `limit` iterators at a time. Results keep the input order.
 */
export function mapLimit(items, limit, iterator, callback) {
  callback = once(callback);
  const list = Array.from(items);
  const results = new Array(list.length);
  let started = 0;
  let finished = 0;
  let failed = false;
  if (list.length === 0) return callback(null, results);
  function launch() {
    while (!failed && started < list.length && started - finished < limit) {
      const index = started++;
      iterator(list[index], once((err, value) => {
        if (failed) return;
        if (err) {
          failed = true;
          return callback(err);
        }
        results[index] = value;
        finished++;
        if (finished === list.length) return callback(null, results);
        launch();
      }));
    }
  }
  launch();
}
