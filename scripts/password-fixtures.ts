import { runCauseEffect } from "../src/backend/effect-boundary";
import type { TeamStore } from "../src/main/team-store";

interface PasswordFixture {
  username: string;
  password: string;
}

interface FixtureReply {
  status: number;
  body: unknown;
}

export function passwordSignIn(store: TeamStore, { username, password }: PasswordFixture): Promise<FixtureReply> {
  return reply(200, () => runCauseEffect(store.login(username, password)));
}

export function passwordJoin(
  store: TeamStore,
  { inviteToken, username, password }: PasswordFixture & { inviteToken: string },
): Promise<FixtureReply> {
  return reply(201, () => runCauseEffect(store.acceptInvite(inviteToken, username, password)));
}

async function reply(status: number, run: () => Promise<unknown>): Promise<FixtureReply> {
  try {
    return { status, body: await run() };
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}
