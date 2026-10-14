import * as api from './api.mjs';

export async function adminNames() {
  const users = await Promise.all(api.userIds().map((id) => api.fetchUserData(id)));
  return users.filter((u) => u.role === 'admin').map((u) => u.name);
}
