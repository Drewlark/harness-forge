export class ArgError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArgError';
  }
}

export function parseArgs(argv, spec) {
  const options = {};
  const positionals = [];
  for (const [name, opt] of Object.entries(spec)) {
    if (opt.default !== undefined) options[name] = opt.default;
    else if (opt.type === 'boolean') options[name] = false;
  }
  const byShort = new Map();
  for (const [name, opt] of Object.entries(spec)) if (opt.short) byShort.set(opt.short, name);

  let i = 0;
  const takeNext = (name) => {
    if (i + 1 >= argv.length) throw new ArgError(`missing value: ${name}`);
    i += 1;
    return argv[i];
  };

  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      const opt = Object.hasOwn(spec, key) ? spec[key] : undefined;
      if (opt) {
        if (opt.type === 'boolean') options[key] = true;
        else options[key] = inline !== undefined ? inline : takeNext(key);
        continue;
      }
      if (key.startsWith('no-') && inline === undefined) {
        const base = key.slice(3);
        if (Object.hasOwn(spec, base) && spec[base].type === 'boolean') {
          options[base] = false;
          continue;
        }
      }
      throw new ArgError(`unknown option: ${eq === -1 ? arg : arg.slice(0, eq)}`);
    }
    if (arg.length === 2 && arg[0] === '-') {
      const name = byShort.get(arg[1]);
      if (!name) throw new ArgError(`unknown option: ${arg}`);
      if (spec[name].type === 'boolean') {
        options[name] = true;
      } else {
        if (i + 1 >= argv.length) throw new ArgError(`missing value: ${name}`);
        options[name] = argv[i + 1];
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const name = byShort.get(arg[j]);
        if (!name) throw new ArgError(`unknown option: -${arg[j]}`);
        if (spec[name].type === 'boolean') {
          options[name] = true;
          continue;
        }
        const rest = arg.slice(j + 1);
        options[name] = rest !== '' ? rest : takeNext(name);
        break;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { options, positionals };
}
