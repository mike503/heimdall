/** Minimal logger — prefer @tablerock/standard/common writeLog once boot wiring settles. */
export function writeLog(level, msg, extra) {
  const line = extra === undefined ? msg : `${msg} ${JSON.stringify(extra)}`;
  const out = `[heimdall] ${level}: ${line}`;
  if (level === 'error') console.error(out);
  else console.log(out);
}
