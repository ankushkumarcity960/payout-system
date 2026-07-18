let counters = {};

/**
 * Simple, dependency-free monotonic ID generator, namespaced by prefix.
 * In a real system this would be replaced by DB-generated UUIDs / auto-increment PKs.
 */
function nextId(prefix) {
  counters[prefix] = (counters[prefix] || 0) + 1;
  return `${prefix}_${counters[prefix]}`;
}

module.exports = { nextId };
