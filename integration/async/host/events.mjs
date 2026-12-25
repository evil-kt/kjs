const host = /** @type {{handlers:Set<Function>, errors:string[]}} */ (/** @type {unknown} */(globalThis))
export default {
  /** @param {Function} f */
  on(f){host.handlers.add(f)},
  /** @param {Function} f */
  off(f){host.handlers.delete(f)},
  /** @param {Error} e */
  error(e){host.errors.push(e.message)}
}
