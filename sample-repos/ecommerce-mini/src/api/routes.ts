import { loginWithEmail } from "../services/auth.ts";
import { findUserById } from "../services/user.ts";

export async function handleLoginRoute(email: string, password: string) {
  return loginWithEmail(email, password);
}

export async function handleProfileRoute(userId: string) {
  return findUserById(userId);
}
