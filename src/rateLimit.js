// Sliding window: at most `max` events per `windowMs` for each key.
// Kept in memory, so with several instances each enforces its own window.
function slidingWindow(max, windowMs, now = Date.now) {
  const hits = new Map();
  setInterval(() => {
    for (const [key, times] of hits) if (times.at(-1) <= now() - windowMs) hits.delete(key);
  }, windowMs).unref();
  return (key) => {
    const recent = (hits.get(key) || []).filter((t) => t > now() - windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(now());
    hits.set(key, recent);
    return allowed;
  };
}
module.exports = { slidingWindow };
