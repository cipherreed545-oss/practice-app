// The sign-in service ("identity provider"): creates the account when an admin invites someone.
// - In AWS: Amazon Cognito creates the account and emails a temporary password. The account's id
//   (Cognito "sub") becomes the user id in our database. Removing a person who has no practice left
//   turns the account off and signs it out everywhere. NOT TESTED until Cognito exists (Phase 7.4).
//   The API's AWS role needs cognito-idp:AdminCreateUser, AdminGetUser, ListUsers, AdminDisableUser,
//   AdminEnableUser, AdminUserGlobalSignOut and DescribeUserPool on this user pool only.
// - Locally: a stand-in that keeps invited dummy people in a JSON file outside the project; they
//   then appear in the development sign-in list. No email is sent.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  AdminCreateUserCommand, AdminDisableUserCommand, AdminEnableUserCommand, AdminGetUserCommand, AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient, DescribeUserPoolCommand, ListUsersCommand, UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import type { CognitoSettings } from './config.ts';

export interface IdentityProvider {
  /** Create (or find) the sign-in account for this email; returns its user id. */
  createUser(email: string): Promise<string>;
  /** Turn the account off and end all its sign-ins, when the person has no practice left (F17). */
  disableUser(userId: string): Promise<void>;
  /** Turn the account back on, when a removed person is invited again. */
  enableUser(userId: string): Promise<void>;
}

export interface DevAccount {
  id: string;
  /** Empty for the fixed dummy users, which are only recorded here once they are turned off. */
  email: string;
  disabled?: boolean;
}

/** Local stand-in: accounts are kept in a JSON file, so they survive an API restart. */
export function devIdentityProvider(file: string): IdentityProvider & { accounts(): DevAccount[]; isDisabled(id: string): boolean } {
  const read = (): DevAccount[] => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as DevAccount[]) : []);
  const write = (accounts: DevAccount[]) => writeFileSync(file, JSON.stringify(accounts, null, 1), { mode: 0o600 });
  const setDisabled = (userId: string, disabled: boolean) => {
    const accounts = read();
    const found = accounts.find((a) => a.id === userId);
    if (found) found.disabled = disabled;
    else if (disabled) accounts.push({ id: userId, email: '', disabled: true });   // a fixed dummy user
    write(accounts);
  };
  return {
    /** Invited accounts that can sign in (the fixed dummy users are listed by the dev routes). */
    accounts: () => read().filter((a) => a.email !== '' && !a.disabled),
    isDisabled: (id) => read().some((a) => a.id === id && a.disabled),
    async createUser(email) {
      const accounts = read();
      const found = accounts.find((a) => a.email === email);
      if (found) return found.id;
      const account = { id: randomUUID(), email };
      write([...accounts, account]);
      return account.id;
    },
    disableUser: async (userId) => setDisabled(userId, true),
    enableUser: async (userId) => setDisabled(userId, false),
  };
}

export function cognitoIdentityProvider(c: CognitoSettings): IdentityProvider {
  const client = new CognitoIdentityProviderClient({ region: c.region });
  const subOf = (attrs: { Name?: string; Value?: string }[] | undefined) => attrs?.find((a) => a.Name === 'sub')?.Value;
  return {
    async createUser(email) {
      try {
        const res = await client.send(new AdminCreateUserCommand({
          UserPoolId: c.userPoolId,
          Username: email,
          UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
          DesiredDeliveryMediums: ['EMAIL'],
        }));
        const sub = subOf(res.User?.Attributes);
        if (sub) return sub;
      } catch (err) {
        if (!(err instanceof UsernameExistsException)) throw err;
      }
      const existing = await client.send(new AdminGetUserCommand({ UserPoolId: c.userPoolId, Username: email }));
      const sub = subOf(existing.UserAttributes);
      if (!sub) throw new Error('The sign-in service returned no account id');
      return sub;
    },
    async disableUser(userId) {
      const username = await usernameOf(userId);
      await client.send(new AdminDisableUserCommand({ UserPoolId: c.userPoolId, Username: username }));
      // Ends every sign-in, including refresh tokens, so no new access token can be issued (F9, F17).
      await client.send(new AdminUserGlobalSignOutCommand({ UserPoolId: c.userPoolId, Username: username }));
    },
    async enableUser(userId) {
      await client.send(new AdminEnableUserCommand({ UserPoolId: c.userPoolId, Username: await usernameOf(userId) }));
    },
  };

  /** Cognito's admin calls take the account's user name; our user id is its "sub", so look it up. */
  async function usernameOf(userId: string): Promise<string> {
    if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error('Not an account id');
    const res = await client.send(new ListUsersCommand({ UserPoolId: c.userPoolId, Filter: `sub = "${userId}"`, Limit: 1 }));
    const username = res.Users?.[0]?.Username;
    if (!username) throw new Error('The sign-in service has no account with this id');
    return username;
  }
}

export class MfaNotRequired extends Error {}

/**
 * Multi-factor sign-in is required for everyone (decision 2026-11-30). Cognito's access tokens do
 * not say whether a second factor was used, so the API cannot check it per request; instead the API
 * refuses to start unless the user pool itself requires it ("MFA: required"), which makes Cognito
 * ask for the second factor at every sign-in. Phase 7's infrastructure code sets that.
 */
export async function assertMfaRequired(
  c: CognitoSettings,
  describe: (poolId: string) => Promise<{ MfaConfiguration?: string }> = async (poolId) => {
    const client = new CognitoIdentityProviderClient({ region: c.region });
    const res = await client.send(new DescribeUserPoolCommand({ UserPoolId: poolId }));
    return res.UserPool ?? {};
  },
): Promise<void> {
  const pool = await describe(c.userPoolId);
  if (pool.MfaConfiguration !== 'ON') {
    throw new MfaNotRequired(`Cognito user pool ${c.userPoolId} must require multi-factor sign-in (MFA "ON"); it is "${pool.MfaConfiguration ?? 'unknown'}".`);
  }
}
