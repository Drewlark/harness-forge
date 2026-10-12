// Every error layercfg throws is a ConfigError.
//   new ConfigError('duplicate key port', { file: 'app.ini', line: 7 })  -> 'app.ini:7: duplicate key port'
//   new ConfigError('unknown reference db.host', { key: 'server.url' })  -> 'server.url: unknown reference db.host'
export class ConfigError extends Error {
  constructor(reason, { file, line, key } = {}) {
    let where = '';
    if (file !== undefined) where = line !== undefined ? `${file}:${line}` : String(file);
    else if (key !== undefined) where = key;
    super(where ? `${where}: ${reason}` : reason);
    this.name = 'ConfigError';
    this.reason = reason;
    this.file = file;
    this.line = line;
    this.key = key;
  }
}
