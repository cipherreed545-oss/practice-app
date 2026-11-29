// The sign-in service ("identity provider"): creates the account when an admin invites someone.
// - In AWS: Amazon Cognito creates the account and emails a temporary password. The account's id
//   (Cognito "sub") becomes the user id in our database. NOT TESTED until Cognito exists (Phase 7).
// - Locally: a stand-in that keeps invited dummy people in a JSON file outside the project; they
//   then appear in the development sign-in list. No email is sent.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  AdminCreateUserCommand, AdminGetUserCommand, CognitoIdentityProviderClient, DescribeUserPoolCommand, UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import type { CognitoSettings } from './config.ts';

export interface IdentityProvider {
  /** Create (or find) the sign-in account for this email; returns its user id. */
  createUser(email: string): Promise<string>;
}

export interface DevAccount {
  id: string;
  email: string;
}

/** Local stand-in: accounts are kept in a JSON file, so they survive an API restart. */
export function devIdentityProvider(file: string): IdentityProvider & { accounts(): DevAccount[] } {
  const read = (): DevAccount[] => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as DevAccount[]) : []);
  return {
    accounts: read,
    async createUser(email) {
      const accounts = read();
      const found = accounts.find((a) => a.email === email);
      if (found) return found.id;
      const account = { id: randomUUID(), email };
      writeFileSync(file, JSON.stringify([...accounts, account], null, 1), { mode: 0o600 });
      return account.id;
    },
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
  };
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
