import { isRecord } from '@/utils/helpers';

const transientCodes = new Set([
  'service_unavailable_error',
  'overloaded_error',
  'server_overloaded',
  'temporarily_unavailable',
  'transient_error',
]);

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

// Some providers put an entire JSON/SSE error event in a string field. Only take
// its human-readable message. Never fall back to rendering an envelope or headers.
export function readUpstreamStatus(raw: unknown) {
  let value = raw;
  for (let level = 0; level < 2 && typeof value === 'string'; level++) {
    const source = value.trim();
    const start = source.indexOf('{');
    if (start < 0 && !source.startsWith('"') && !source.startsWith('["')) break;
    try {
      value = JSON.parse(source.startsWith('"') ? source : source.slice(Math.max(start, 0)));
    } catch {
      value = null;
    }
  }

  const body = isRecord(value) ? value : {};
  const error = isRecord(body.error) ? body.error : body;
  const detail = text(error.message) || text(body.message) || text(body.error) || text(value);
  const type = text(error.type).toLowerCase();
  const code = text(error.code).toLowerCase();
  const temporary =
    transientCodes.has(type) ||
    transientCodes.has(code) ||
    (!type &&
      !code &&
      (transientCodes.has(detail.toLowerCase()) ||
        /^(?:transient upstream error|our servers are currently overloaded(?:\. please try again later)?\.?)$/i.test(
          detail
        )));
  const message = /[{}\r\n]|^\[object Object\]|retry-after|sequence_number/i.test(detail)
    ? ''
    : detail;
  return { temporary, message };
}
