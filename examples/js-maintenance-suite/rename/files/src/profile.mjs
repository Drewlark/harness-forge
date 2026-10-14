import { fetchUserData } from './api.mjs';

export async function profileSummary(id) {
  const user = await fetchUserData(id);
  // fetchUserData resolves to null for unknown ids
  return user ? `${user.name} (${user.role})` : 'unknown user';
}
