import { AsyncLocalStorage } from "node:async_hooks";

import type { Role } from "@/server/permissions";

// Work done for a signed-in person without their browser session: the staff Telegram bot acts as
// the employee whose chat it is. Inside actAs() requireCompany() returns this person instead of
// reading the session cookie, so server actions keep checking rights, validating and logging as
// usual. Only server code that has already established who the person is calls actAs()
// (src/app/api/internal/telegram, checked by the shared secret and the chat's link).

export type ActingUser = {
  userId: string;
  login: string;
  companyId: string;
  role: Role;
  fullName: string | null;
};

const acting = new AsyncLocalStorage<ActingUser>();

export function actAs<T>(user: ActingUser, body: () => Promise<T>): Promise<T> {
  return acting.run(user, body);
}

export function actingUser(): ActingUser | null {
  return acting.getStore() ?? null;
}
