// @ts-check

/**
 * Who is writing, and who waits for whom. A writer that reads a region someone
 * else is writing gets the new text, so it waits until that one has submitted.
 * When writers would wait for each other, the one whose regions come first in
 * the document goes on with the old text.
 *
 * @typedef {{place: number, after: Waiter[]}} Waiter  place: in the document; after: the ones it starts after
 * @typedef {{by: Waiter, on: Waiter, giveUp: () => void}} Read
 */
export class Turns {
  constructor() {
    /** @type {Map<Waiter, {submitted: Promise<boolean>, submit: () => void}>} */
    this.open = new Map()
    /** @type {Set<Read>} */
    this.reads = new Set()
  }

  /** @param {Waiter} writer */
  begin(writer) {
    let submit = () => {}
    const submitted = new Promise(resolve => (submit = () => resolve(true)))
    this.open.set(writer, { submitted, submit })
  }

  /** @param {Waiter} writer */
  end(writer) {
    this.open.get(writer)?.submit()
    this.open.delete(writer)
  }

  /**
   * Wait until `on` has submitted.
   * @param {Waiter} by
   * @param {Waiter} on
   * @returns {Promise<boolean>} false: it cannot wait for that, and goes on with the old text
   */
  async wait(by, on) {
    const turn = this.open.get(on)
    if (!turn) return true
    let giveUp = () => {}
    const gaveUp = new Promise(resolve => (giveUp = () => resolve(false)))
    /** @type {Read} */
    const read = { by, on, giveUp }
    // the circles that this read would close
    for (let circle; (circle = this.path(on, by)); ) {
      const first = [read, ...circle].sort((a, b) => a.by.place - b.by.place)[0]
      if (first === read) return false
      this.reads.delete(first)
      first.giveUp()
    }
    this.reads.add(read)
    const result = await Promise.race([turn.submitted, gaveUp])
    this.reads.delete(read)
    return result
  }

  /**
   * The reads through which `from` waits for `to`; null when it does not.
   * @param {Waiter} from
   * @param {Waiter} to
   * @param {Set<Waiter>} [seen]
   * @returns {Read[]|null}
   */
  path(from, to, seen = new Set()) {
    if (from === to) return []
    if (seen.has(from) || !this.open.has(from)) return null
    seen.add(from)
    for (const next of from.after) {
      const path = this.path(next, to, seen)
      if (path) return path
    }
    for (const read of this.reads) {
      const path = read.by === from ? this.path(read.on, to, seen) : null
      if (path) return [read, ...path]
    }
    return null
  }
}
