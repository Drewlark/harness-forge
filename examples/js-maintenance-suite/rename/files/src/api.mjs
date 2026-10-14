const USERS = new Map([
  [1, { id: 1, name: 'Ada', role: 'admin' }],
  [2, { id: 2, name: 'Linus', role: 'user' }],
  [3, { id: 3, name: 'Grace', role: 'admin' }],
]);

/** Look up a user by id. Resolves to the user or null. */
export async function fetchUserData(id) {
  return USERS.get(id) ?? null;
}

export function userIds() {
  return [...USERS.keys()];
}
