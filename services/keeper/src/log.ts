// Structured JSON logs: one object per line, `{ ts, level, msg, ...fields }`. bigint becomes a decimal string,
// PublicKey its base58, Uint8Array hex and Error its message. Never pass key material here: the keeper logs only its
// public key.
export type Level = 'debug' | 'info' | 'warn' | 'error';
export type Fields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
}

const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function parseLevel(v: string | undefined): Level {
  const l = (v ?? '').trim().toLowerCase();
  return l === 'debug' || l === 'info' || l === 'warn' || l === 'error' ? l : 'info';
}

function replacer(_k: string, v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (v instanceof Error) return v.message;
  if (v !== null && typeof v === 'object' && 'toBase58' in v && typeof (v as { toBase58: unknown }).toBase58 === 'function') {
    return (v as { toBase58(): string }).toBase58();
  }
  return v;
}

export function jsonLogger(opts: { level?: Level; write?: (line: string) => void; clock?: () => Date } = {}): Logger {
  const min = RANK[opts.level ?? 'info'];
  const write = opts.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const clock = opts.clock ?? (() => new Date());
  const emit = (level: Level, msg: string, fields?: Fields) => {
    if (RANK[level] < min) return;
    let line: string;
    try {
      line = JSON.stringify({ ts: clock().toISOString(), level, msg, ...fields }, replacer);
    } catch {
      line = JSON.stringify({ ts: clock().toISOString(), level, msg, note: 'fields were not serialisable' });
    }
    write(line);
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}

/** A logger that keeps every entry in memory (tests). */
export function memoryLogger(): Logger & { entries: Array<{ level: Level; msg: string; fields: Fields }> } {
  const entries: Array<{ level: Level; msg: string; fields: Fields }> = [];
  const push = (level: Level) => (msg: string, fields: Fields = {}) => {
    entries.push({ level, msg, fields });
  };
  return { entries, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') };
}
