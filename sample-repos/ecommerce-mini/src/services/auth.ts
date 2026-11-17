import { findUserByEmail } from "./user.ts";

export interface AuthSession {
  token: string;
  userId: string;
}

export async function loginWithEmail(
  email: string,
  password: string,
): Promise<AuthSession> {
  const user = await findUserByEmail(email);
  if (!user || user.passwordHash !== `hash:${password}`) {
    throw new Error("Invalid credentials");
  }
  return {
    token: `tok_${user.id}`,
    userId: user.id,
  };
}
