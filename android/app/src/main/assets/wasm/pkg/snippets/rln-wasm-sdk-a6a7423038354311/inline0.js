
const __rln_vss_lock_releasers = {};
export function __rln_vss_acquire_lock(name) {
  return new Promise((resolve, reject) => {
    if (!navigator.locks || !navigator.locks.request) { resolve(true); return; }
    navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return; }
      resolve(true);
      // Hold the lock until released: the callback's returned promise stays pending.
      return new Promise((release) => { __rln_vss_lock_releasers[name] = release; });
    }).catch((e) => reject(e));
  });
}
export function __rln_vss_release_lock(name) {
  const r = __rln_vss_lock_releasers[name];
  if (r) { delete __rln_vss_lock_releasers[name]; r(); }
}
