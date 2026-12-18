// Only a completed forward delivery can advance the customer order.
const ranks = { New: 0, Preparing: 1, Shipped: 2, Delivered: 3 };
export function resolveCarrierStatus({ current, rawStatus, statusCode, isReturn }) {
  if (isReturn || !Object.hasOwn(ranks, current) || current === 'Delivered') return current;
  const status = String(rawStatus || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (/\b(undelivered|un\s+delivered|not\s+delivered|rto|return|returned|cancelled|canceled|failed|lost)\b/.test(status)) return current;
  let next = null;
  if (status === 'delivered' || status === 'shipment delivered' || (!status && statusCode === 7)) next = 'Delivered';
  else if ([6, 17, 18, 19].includes(statusCode) || /^(shipped|in transit|out for delivery|out for pickup|picked up)$/.test(status)) next = 'Shipped';
  return next && ranks[next] > ranks[current] ? next : current;
}

function carrierTime(value) {
  const text = String(value || '').trim();
  const match = /^(\d{2}) (\d{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(text);
  if (match) return Date.parse(`${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:${match[6]}Z`);
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text) ? text.replace(' ', 'T') + 'Z' : text;
  return normalized ? Date.parse(normalized) : NaN;
}

export function isStaleCarrierEvent(event, previousTimestamp) {
  if (!previousTimestamp) return false;
  const previous = carrierTime(previousTimestamp);
  const incoming = carrierTime(event.timestamp);
  return Number.isFinite(previous) && (!Number.isFinite(incoming) || incoming < previous);
}
