/** One JSON object per line, which log services can search by field. */
function write(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, msg, time: new Date().toISOString(), ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}

const describe = (err: unknown) => (err instanceof Error ? (err.stack ?? err.message) : String(err));

export const log = {
  info: (msg: string, fields?: Record<string, unknown>) => write('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write('warn', msg, fields),
  error: (msg: string, err?: unknown, fields?: Record<string, unknown>) =>
    write('error', msg, { ...(err === undefined ? {} : { error: describe(err) }), ...fields }),
};
