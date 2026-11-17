import { queryUserByEmail, queryUserById, type UserRecord } from "../db/client.ts";

export async function findUserByEmail(email: string): Promise<UserRecord | null> {
  return queryUserByEmail(email);
}

export async function findUserById(id: string): Promise<UserRecord | null> {
  return queryUserById(id);
}
