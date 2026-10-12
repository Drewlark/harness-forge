const LB = 0.45359237;

// name -> [dimension, factor to the base unit (m, kg) or temperature scale]
const UNITS = {};
function define(dimension, factor, ...names) {
  for (const n of names) UNITS[n] = { dimension, factor, name: names[0] };
}

define('length', 1, 'm', 'meter', 'meters', 'metre', 'metres');
define('length', 1000, 'km', 'kilometer', 'kilometers');
define('length', 0.01, 'cm', 'centimeter', 'centimeters');
define('length', 0.0254, 'in', 'inch', 'inches');
define('length', 0.3048, 'ft', 'foot', 'feet');
define('length', 0.9144, 'yd', 'yard', 'yards');
define('length', 1609.344, 'mi', 'mile', 'miles');
define('mass', 1, 'kg', 'kilogram', 'kilograms');
define('mass', 0.001, 'g', 'gram', 'grams');
define('mass', LB, 'lb', 'lbs', 'pound', 'pounds');
define('mass', LB / 16, 'oz', 'ounce', 'ounces');
define('temperature', null, 'c', 'celsius');
define('temperature', null, 'f', 'fahrenheit');
define('temperature', null, 'k', 'kelvin');

function lookup(unit) {
  const u = typeof unit === 'string' ? UNITS[unit.trim().toLowerCase()] : undefined;
  if (!u) throw new RangeError(`unknown unit: ${unit}`);
  return u;
}

function toKelvin(value, name) {
  if (name === 'c') return value + 273.15;
  if (name === 'f') return ((value - 32) * 5) / 9 + 273.15;
  return value;
}

function fromKelvin(k, name) {
  if (name === 'c') return k - 273.15;
  if (name === 'f') return ((k - 273.15) * 9) / 5 + 32;
  return k;
}

function round(x, precision) {
  const f = 10 ** precision;
  return (Math.sign(x) * Math.round(Math.abs(x) * f)) / f;
}

export function convert(value, from, to, precision) {
  const a = UNITS[from.trim().toLowerCase()];
  const b = UNITS[to.trim().toLowerCase()];
  if (a?.dimension !== b?.dimension) throw new TypeError(`cannot convert ${from} to ${to}`);
  if (!a || !b) throw new RangeError(`unknown unit: ${!a ? from : to}`);
  if (a.dimension !== b.dimension) throw new TypeError(`cannot convert ${a.dimension} to ${b.dimension}`);
  let result;
  if (a.dimension === 'temperature') {
    const k = toKelvin(value, a.name);
    if (k < 0) throw new RangeError(`temperature below absolute zero: ${value} ${from}`);
    result = fromKelvin(k, b.name);
  } else {
    result = (value * a.factor) / b.factor;
  }
  return precision === undefined ? result : round(result, precision);
}
