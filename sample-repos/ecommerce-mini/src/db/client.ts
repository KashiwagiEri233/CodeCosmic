export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
}

const USERS: UserRecord[] = [
  { id: "u_1", email: "alice@example.com", passwordHash: "hash:secret" },
];

export async function queryUserByEmail(email: string): Promise<UserRecord | null> {
  return USERS.find((u) => u.email === email) ?? null;
}

export async function queryUserById(id: string): Promise<UserRecord | null> {
  return USERS.find((u) => u.id === id) ?? null;
}
