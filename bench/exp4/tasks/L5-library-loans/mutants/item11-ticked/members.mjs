// Library members. Ids are small integers shown as M0001, M0002, ...

/** Per-tier lending rules: how many loans a member may hold at once and how long a loan runs. */
export const TIERS = {
  standard: { loanLimit: 3, loanDays: 14 },
  premium: { loanLimit: 8, loanDays: 30 },
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** 42 -> 'M0042'. */
export function formatMemberId(id) {
  return 'M' + String(id).padStart(4, '0');
}

/** 42, '42' or 'M0042' -> 42. Throws `invalid member id: <s>` for anything else. */
export function parseMemberId(s) {
  if (Number.isInteger(s) && s > 0) return s;
  const m = /^(?:M)?(\d+)$/.exec(String(s).trim());
  if (!m || Number(m[1]) < 1) throw new Error(`invalid member id: ${s}`);
  return Number(m[1]);
}

export class Members {
  #members = new Map();
  #nextId = 1;

  add({ name, email, tier = 'standard' } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('name is required');
    if (typeof email !== 'string' || !EMAIL.test(email.trim())) throw new Error(`invalid email: ${email}`);
    if (!Object.hasOwn(TIERS, tier)) throw new Error(`unknown tier: ${tier}`);
    const normalized = email.trim().toLowerCase();
    if ([...this.#members.values()].some((m) => m.email.toLowerCase() === normalized)) throw new Error(`duplicate email: ${normalized}`);
    const member = { id: this.#nextId++, name: name.trim(), email: normalized, tier };
    this.#members.set(member.id, member);
    return member;
  }

  /** Puts back a member loaded from storage, keeping its id. */
  restore({ id, name, email, tier }) {
    if (!Number.isInteger(id) || id < 1) throw new Error(`invalid member id: ${id}`);
    if (this.#members.has(id)) throw new Error(`duplicate member id: ${id}`);
    const member = { id, name, email, tier };
    this.#members.set(id, member);
    this.#nextId = Math.max(this.#nextId, id + 1);
    return member;
  }

  /** The member with this id; throws `no such member: <id>`. */
  get(id) {
    const member = this.#members.get(id);
    if (!member) throw new Error(`no such member: ${id}`);
    return member;
  }

  list() {
    return [...this.#members.values()].sort((a, b) => a.id - b.id);
  }

  setTier(id, tier) {
    if (!Object.hasOwn(TIERS, tier)) throw new Error(`unknown tier: ${tier}`);
    const member = this.get(id);
    member.tier = tier;
    return member;
  }

  rules(id) {
    return TIERS[this.get(id).tier];
  }
}
